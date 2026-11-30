from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets
import uuid
from collections import Counter
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qs, quote, urlencode, urlparse

import httpx
import numpy as np
import pandas as pd
import psycopg
from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from psycopg.types.json import Jsonb
from rapidfuzz.fuzz import ratio

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://form_dashboard:form_dashboard@localhost:5432/form_dashboard",
)
CLIENT_ORIGIN = os.getenv("CLIENT_ORIGIN", "http://localhost:5173")
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_RECORDS = 25_000
ZOHO_REPORT_HOST = "forms.zohopublic.com"
ZOHO_PAGE_SIZE = 100
MAX_ZOHO_RECORDS = 10_000
ZOHO_DATA_CENTER = os.getenv("ZOHO_DATA_CENTER", "in").strip().lower()
ZOHO_REDIRECT_URI = os.getenv(
    "ZOHO_REDIRECT_URI", "http://localhost:8000/api/zoho/oauth/callback"
)
ZOHO_OAUTH_SCOPES = "ZohoForms.api.forms.READ,ZohoForms.api.records.READ"
GOOGLE_REDIRECT_URI = os.getenv(
    "GOOGLE_REDIRECT_URI", "http://localhost:8000/api/google/oauth/callback"
)
GOOGLE_OAUTH_SCOPES = "https://www.googleapis.com/auth/spreadsheets.readonly"
GOOGLE_SHEETS_API_URL = "https://sheets.googleapis.com/v4"
ZOHO_SUPPORTED_DATA_CENTERS = {
    "ca",
    "com",
    "com.au",
    "com.cn",
    "eu",
    "in",
    "jp",
    "sa",
    "com.tr",
}
DESIGNATION_SIMILARITY_THRESHOLD = 90
MAX_DESIGNATIONS_FOR_SIMILARITY = 1_000


class AnalysisRequest(BaseModel):
    group_by: str | None = None
    duplicate_columns: list[str] = Field(default_factory=list)
    filter_column: str | None = None
    filter_value: str | None = None
    filters: dict[str, str] = Field(default_factory=dict)
    search: str = ""


class EventCreateRequest(BaseModel):
    title: str
    event_date: date | None = None
    location: str = ""
    description: str = ""


class GoogleSheetConnectRequest(BaseModel):
    url: str


class GoogleSheetMetadataRequest(BaseModel):
    url: str


class GoogleApiSheetConnectRequest(BaseModel):
    url: str
    sheet_id: str


class ZohoFormConnectRequest(BaseModel):
    form_id: str


class DesignationMergeRequest(BaseModel):
    source_value: str
    canonical_value: str


class DesignationMergeUndoRequest(BaseModel):
    source_value: str


def _find_column(frame: pd.DataFrame, candidates: tuple[str, ...]) -> str | None:
    normalized_columns = {
        re.sub(r"[^a-z0-9]+", " ", str(column).casefold()).strip(): str(column)
        for column in frame.columns
    }
    return next(
        (normalized_columns[column] for column in candidates if column in normalized_columns),
        None,
    )


def clean_dataframe(frame: pd.DataFrame) -> pd.DataFrame:
    cleaned = frame.copy()
    cleaned.columns = [str(column).strip() for column in cleaned.columns]
    if cleaned.columns.duplicated().any():
        raise ValueError("The file contains duplicate column names.")

    for column in cleaned.columns:
        if pd.api.types.is_object_dtype(cleaned[column]) or pd.api.types.is_string_dtype(
            cleaned[column]
        ):
            values = cleaned[column].astype("string").str.strip()
            cleaned[column] = values.replace("", pd.NA)

    name_column = _find_column(
        cleaned,
        ("name", "full name", "participant name", "visitor name", "attendee name"),
    )
    if name_column and (
        pd.api.types.is_object_dtype(cleaned[name_column])
        or pd.api.types.is_string_dtype(cleaned[name_column])
    ):
        cleaned[name_column] = (
            cleaned[name_column]
            .astype("string")
            .str.replace(",", " ", regex=False)
            .str.replace(r"\s+", " ", regex=True)
            .str.strip()
            .replace("", pd.NA)
        )

    return cleaned.replace({np.nan: pd.NA})


def _resolve_designation(value: str, aliases: dict[str, str]) -> str:
    seen: set[str] = set()
    while value in aliases:
        if value in seen:
            raise ValueError("Designation merges contain a cycle.")
        seen.add(value)
        value = aliases[value]
    return value


def _apply_designation_aliases(
    frame: pd.DataFrame, aliases: dict[str, str]
) -> pd.DataFrame:
    column = _find_column(frame, ("designation", "job title", "role"))
    if not aliases or not column:
        return frame

    merged = frame.copy()
    merged[column] = merged[column].map(
        lambda value: (
            _resolve_designation(str(value).strip(), aliases)
            if pd.notna(value)
            else value
        )
    )
    return merged


def _merged_designation_aliases(
    aliases: dict[str, str], source_value: str, canonical_value: str
) -> dict[str, str]:
    source = _resolve_designation(source_value, aliases)
    canonical = _resolve_designation(canonical_value, aliases)
    if source == canonical:
        raise ValueError("These designation values are already merged.")

    updated = aliases.copy()
    updated[source] = canonical
    return updated


def build_designation_merge_report(
    frame: pd.DataFrame, aliases: dict[str, str]
) -> dict[str, Any]:
    column = _find_column(frame, ("designation", "job title", "role"))
    if not column:
        return {
            "available": False,
            "reason": "This dataset has no designation column.",
            "designation_column": None,
            "similarity_threshold": DESIGNATION_SIMILARITY_THRESHOLD,
            "suggestions_truncated": False,
            "values": [],
            "canonical_values": [],
            "suggestions": [],
            "merges": [],
        }

    raw_values = frame[column].astype("string").fillna("").str.strip()
    raw_values = raw_values[raw_values != ""]
    raw_counts = {
        str(value): int(count)
        for value, count in raw_values.value_counts().items()
    }
    canonical_counts: Counter[str] = Counter()
    for value, count in raw_counts.items():
        canonical_counts[_resolve_designation(value, aliases)] += count

    canonical_values = sorted(
        canonical_counts,
        key=lambda value: (
            -canonical_counts[value],
            len(value),
            value.casefold(),
            value,
        ),
    )
    candidate_values = canonical_values[:MAX_DESIGNATIONS_FOR_SIMILARITY]
    best_suggestions: dict[str, tuple[tuple[Any, ...], dict[str, Any]]] = {}
    for index, left in enumerate(candidate_values):
        for right in candidate_values[index + 1 :]:
            similarity = ratio(left.casefold(), right.casefold())
            if similarity < DESIGNATION_SIMILARITY_THRESHOLD:
                continue
            canonical, source = sorted(
                (left, right),
                key=lambda value: (
                    -canonical_counts[value],
                    len(value),
                    value.casefold(),
                    value,
                ),
            )
            suggestion = {
                "source_value": source,
                "suggested_value": canonical,
                "similarity": round(similarity, 1),
                "source_count": canonical_counts[source],
                "suggested_count": canonical_counts[canonical],
            }
            rank = (
                similarity,
                canonical_counts[canonical],
                -len(canonical),
                canonical.casefold(),
                canonical,
            )
            existing = best_suggestions.get(source)
            if existing is None or rank > existing[0]:
                best_suggestions[source] = (rank, suggestion)

    suggestions = [
        item[1]
        for item in sorted(
            best_suggestions.values(),
            key=lambda item: (
                -item[1]["similarity"],
                item[1]["source_value"].casefold(),
            ),
        )
    ]
    return {
        "available": True,
        "designation_column": column,
        "similarity_threshold": DESIGNATION_SIMILARITY_THRESHOLD,
        "suggestions_truncated": len(canonical_values) > len(candidate_values),
        "canonical_values": [
            {"value": value, "count": canonical_counts[value]}
            for value in canonical_values
        ],
        "values": [
            {
                "value": value,
                "count": raw_counts[value],
                "canonical_value": _resolve_designation(value, aliases),
            }
            for value in sorted(
                raw_counts,
                key=lambda label: (-raw_counts[label], label.casefold()),
            )
        ],
        "suggestions": suggestions,
        "merges": [
            {
                "source_value": source,
                "canonical_value": _resolve_designation(source, aliases),
                "count": raw_counts.get(source, 0),
            }
            for source in sorted(aliases, key=str.casefold)
        ],
    }


def build_registration_summary(frame: pd.DataFrame) -> dict[str, Any]:
    name_column = _find_column(
        frame,
        ("name", "full name", "participant name", "visitor name", "attendee name"),
    )
    day_column = _find_column(
        frame,
        ("day of visiting", "day of visit", "days of visit", "visit day", "day visited"),
    )

    daily_visitors = [
        {"day": f"Day {day_number}", "unique_visitors": None}
        for day_number in (1, 2, 3)
    ]
    all_days_unique_visitors = None
    if name_column and day_column:
        names = frame[name_column].astype("string").fillna("").str.strip().str.casefold()
        visit_days = frame[day_column].astype("string").fillna("")
        all_unique_names: set[str] = set()
        for day_number, summary in enumerate(daily_visitors, start=1):
            visited = visit_days.str.contains(
                rf"\bday\s*{day_number}\b", case=False, regex=True, na=False
            )
            day_names = names[visited]
            day_names = day_names[day_names != ""]
            summary["unique_visitors"] = int(day_names.nunique())
            all_unique_names.update(day_names.tolist())
        all_days_unique_visitors = len(all_unique_names)

    return {
        "total_registrations": int(len(frame)),
        "all_days_unique_visitors": all_days_unique_visitors,
        "daily_visitors": daily_visitors,
        "identity_column": name_column,
        "day_column": day_column,
    }


def _category_counts(
    frame: pd.DataFrame,
    column: str,
    *,
    exclude_blank: bool,
    limit: int = 10,
) -> list[dict[str, Any]]:
    values = frame[column].astype("string").fillna("").str.strip()
    if exclude_blank:
        values = values[values != ""]
    else:
        values = values.replace("", "(Not provided)")
    counts = values.value_counts(dropna=False)
    result = [
        {"label": str(label), "count": int(count)}
        for label, count in counts.items()
    ]
    result.sort(key=lambda item: (-item["count"], item["label"].casefold()))
    return result[:limit]


def build_visualizations(frame: pd.DataFrame) -> dict[str, list[dict[str, Any]]]:
    registration_summary = build_registration_summary(frame)
    designation_column = _find_column(
        frame, ("designation", "job title", "role")
    )
    campus_column = _find_column(frame, ("campus", "campus name"))
    name_column = registration_summary["identity_column"]
    daily_visitors = [
        {"label": day["day"], "count": day["unique_visitors"]}
        for day in registration_summary["daily_visitors"]
        if day["unique_visitors"] is not None
    ]
    return {
        "daily_visitors": daily_visitors,
        "designation_counts": (
            _category_counts(frame, designation_column, exclude_blank=False)
            if designation_column
            else []
        ),
        "campus_counts": (
            _category_counts(frame, campus_column, exclude_blank=False)
            if campus_column
            else []
        ),
        "name_counts": (
            _category_counts(frame, name_column, exclude_blank=True)
            if name_column
            else []
        ),
    }


def dataframe_records(frame: pd.DataFrame) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for row in frame.to_dict(orient="records"):
        record: dict[str, Any] = {}
        for column, value in row.items():
            if value is None or pd.isna(value):
                record[column] = None
            elif isinstance(value, (pd.Timestamp, datetime, date)):
                record[column] = value.isoformat()
            elif isinstance(value, np.generic):
                record[column] = value.item()
            else:
                record[column] = value
        records.append(record)
    return records


def build_attendance_report(frame: pd.DataFrame) -> dict[str, Any]:
    registration_summary = build_registration_summary(frame)
    name_column = registration_summary["identity_column"]
    day_column = registration_summary["day_column"]
    if not name_column or not day_column:
        return {
            "available": False,
            "reason": "Attendance comparison requires a name and a day-of-visiting column.",
            "total_registrations": int(len(frame)),
            "unique_registered_people": None,
            "visited_people": None,
            "not_visited_people": None,
            "attendance_rate": None,
            "records": [],
        }

    names = frame[name_column].astype("string").fillna("").str.strip().str.casefold()
    visit_days = frame[day_column].astype("string").fillna("")
    visited_rows = visit_days.str.contains(
        r"\bday\s*[1-3]\b", case=False, regex=True, na=False
    )
    registered_names = set(names[names != ""].tolist())
    visited_names = set(names[visited_rows & (names != "")].tolist())
    not_visited_names = registered_names.difference(visited_names)
    attendance_records = dataframe_records(frame)
    for index, record in enumerate(attendance_records):
        name = names.iloc[index]
        is_visited = name in visited_names if name else bool(visited_rows.iloc[index])
        record["attendance_status"] = "Visited" if is_visited else "Not visited"

    registered_count = len(registered_names)
    visited_count = len(visited_names)
    return {
        "available": True,
        "total_registrations": int(len(frame)),
        "unique_registered_people": registered_count,
        "visited_people": visited_count,
        "not_visited_people": len(not_visited_names),
        "attendance_rate": (
            round(visited_count / registered_count * 100, 1)
            if registered_count
            else 0.0
        ),
        "records": attendance_records,
    }


def build_analytics(
    frame: pd.DataFrame, request: AnalysisRequest
) -> dict[str, Any]:
    columns = [str(column) for column in frame.columns]
    requested_columns = set(request.duplicate_columns)
    if request.group_by and request.group_by not in columns:
        raise ValueError(f"Unknown grouping column: {request.group_by}")
    unknown_duplicate_columns = requested_columns.difference(columns)
    if unknown_duplicate_columns:
        raise ValueError(
            "Unknown duplicate-detection columns: "
            + ", ".join(sorted(unknown_duplicate_columns))
        )
    if request.filter_column and request.filter_column not in columns:
        raise ValueError(f"Unknown filter column: {request.filter_column}")
    unknown_filter_columns = set(request.filters).difference(columns)
    if unknown_filter_columns:
        raise ValueError(
            "Unknown filter columns: " + ", ".join(sorted(unknown_filter_columns))
        )

    filtered = frame
    filters = dict(request.filters)
    if request.filter_column and request.filter_value is not None:
        filters[request.filter_column] = request.filter_value
    for column, value in filters.items():
        values = filtered[column].astype("string").fillna("")
        if value == "(Not provided)":
            filtered = filtered.loc[values == ""]
        else:
            filtered = filtered.loc[values == value]
    if request.search.strip():
        term = re.escape(request.search.strip())
        matches = pd.Series(False, index=filtered.index)
        for column in columns:
            values = filtered[column].astype("string").fillna("")
            matches |= values.str.contains(term, case=False, regex=True)
        filtered = filtered.loc[matches]

    duplicate_subset = request.duplicate_columns or columns
    if not columns:
        unique_count = len(filtered)
    elif request.duplicate_columns:
        identifiable = filtered.dropna(subset=request.duplicate_columns)
        unidentifiable_count = len(filtered) - len(identifiable)
        unique_count = int(
            identifiable.drop_duplicates(subset=duplicate_subset).shape[0]
            + unidentifiable_count
        )
    else:
        unique_count = int(filtered.drop_duplicates(subset=duplicate_subset).shape[0])
    group_counts: list[dict[str, Any]] = []
    if request.group_by:
        counts = filtered[request.group_by].fillna("(Not provided)").astype(str)
        grouped = counts.value_counts(dropna=False)
        group_counts = [
            {"label": str(label), "count": int(count)}
            for label, count in grouped.items()
        ]
        group_counts.sort(key=lambda item: (-item["count"], item["label"].casefold()))
    filter_values: list[str] = []
    if request.filter_column:
        raw_values = frame[request.filter_column]
        filter_values = sorted(
            {
                "(Not provided)" if pd.isna(value) or str(value) == "" else str(value)
                for value in raw_values
            },
            key=str.casefold,
        )

    numeric_summary: list[dict[str, Any]] = []
    for column in columns:
        numbers = pd.to_numeric(filtered[column], errors="coerce").dropna()
        if not numbers.empty:
            values = numbers.to_numpy(dtype=np.float64)
            numeric_summary.append(
                {
                    "column": column,
                    "count": int(values.size),
                    "sum": float(np.sum(values)),
                    "mean": float(np.mean(values)),
                    "median": float(np.median(values)),
                    "min": float(np.min(values)),
                    "max": float(np.max(values)),
                }
            )

    return {
        "columns": columns,
        "total_records": int(len(frame)),
        "filtered_records": int(len(filtered)),
        "unique_count": unique_count,
        "duplicate_count": int(len(filtered) - unique_count),
        "missing_cells": int(filtered.isna().sum().sum()),
        "group_counts": group_counts,
        "visualizations": build_visualizations(filtered),
        "filter_values": filter_values,
        "numeric_summary": numeric_summary,
        "records": dataframe_records(filtered),
    }


def connect() -> psycopg.Connection[dict[str, Any]]:
    return psycopg.connect(DATABASE_URL, row_factory=psycopg.rows.dict_row)


def initialize_database() -> None:
    with connect() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS datasets (
                id UUID PRIMARY KEY,
                name TEXT NOT NULL,
                source TEXT NOT NULL,
                columns_json JSONB NOT NULL,
                record_count INTEGER NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS dataset_rows (
                dataset_id UUID NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
                row_index INTEGER NOT NULL,
                row_data JSONB NOT NULL,
                PRIMARY KEY (dataset_id, row_index)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS designation_aliases (
                dataset_id UUID NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
                source_value TEXT NOT NULL,
                canonical_value TEXT NOT NULL,
                PRIMARY KEY (dataset_id, source_value),
                CHECK (source_value <> canonical_value)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS events (
                id UUID PRIMARY KEY,
                title TEXT NOT NULL,
                event_date DATE,
                location TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                google_sheet_url TEXT,
                google_sheet_id TEXT,
                google_sheet_gid TEXT,
                google_sheet_tab_name TEXT,
                google_sheet_published BOOLEAN NOT NULL DEFAULT FALSE,
                google_sheet_auth BOOLEAN NOT NULL DEFAULT FALSE,
                google_sheet_hash TEXT,
                zoho_form_id TEXT,
                zoho_form_api_name TEXT,
                zoho_form_name TEXT,
                zoho_form_hash TEXT,
                dataset_id UUID UNIQUE REFERENCES datasets(id) ON DELETE SET NULL,
                last_synced_at TIMESTAMPTZ,
                last_sync_error TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS zoho_form_id TEXT"
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS zoho_form_api_name TEXT"
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS zoho_form_name TEXT"
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS zoho_form_hash TEXT"
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS google_sheet_tab_name TEXT"
        )
        connection.execute(
            "ALTER TABLE events ADD COLUMN IF NOT EXISTS google_sheet_auth BOOLEAN NOT NULL DEFAULT FALSE"
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS zoho_connections (
                id SMALLINT PRIMARY KEY CHECK (id = 1),
                data_center TEXT NOT NULL,
                api_domain TEXT NOT NULL,
                encrypted_refresh_token TEXT NOT NULL,
                encrypted_access_token TEXT NOT NULL,
                access_token_expires_at TIMESTAMPTZ NOT NULL,
                connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS zoho_oauth_states (
                state TEXT PRIMARY KEY,
                event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS google_connections (
                id SMALLINT PRIMARY KEY CHECK (id = 1),
                encrypted_refresh_token TEXT NOT NULL,
                encrypted_access_token TEXT NOT NULL,
                access_token_expires_at TIMESTAMPTZ NOT NULL,
                connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS google_oauth_states (
                state TEXT PRIMARY KEY,
                event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    yield


app = FastAPI(title="Form Dashboard Analytics API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[CLIENT_ORIGIN],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


def persist_dataset(
    name: str, source: str, frame: pd.DataFrame
) -> dict[str, Any]:
    cleaned = clean_dataframe(frame)
    if len(cleaned) > MAX_RECORDS:
        raise HTTPException(
            status_code=413,
            detail=f"Imports are limited to {MAX_RECORDS:,} rows per worksheet.",
        )
    dataset_id = uuid.uuid4()
    records = dataframe_records(cleaned)
    with connect() as connection:
        connection.execute(
            """
            INSERT INTO datasets (id, name, source, columns_json, record_count)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (
                dataset_id,
                name,
                source,
                Jsonb([str(column) for column in cleaned.columns]),
                len(records),
            ),
        )
        with connection.cursor() as cursor:
            cursor.executemany(
                """
                INSERT INTO dataset_rows (dataset_id, row_index, row_data)
                VALUES (%s, %s, %s)
                """,
                [
                    (dataset_id, index, Jsonb(record))
                    for index, record in enumerate(records)
                ],
            )
    return {
        "id": str(dataset_id),
        "name": name,
        "source": source,
        "columns": [str(column) for column in cleaned.columns],
        "record_count": len(records),
        "preview": records[:8],
    }


def replace_dataset_rows(
    dataset_id: uuid.UUID,
    name: str,
    frame: pd.DataFrame,
    source: str = "Google Sheet",
) -> dict[str, Any]:
    cleaned = clean_dataframe(frame)
    if len(cleaned) > MAX_RECORDS:
        raise HTTPException(
            status_code=413,
            detail=f"Imports are limited to {MAX_RECORDS:,} rows per worksheet.",
        )
    records = dataframe_records(cleaned)
    with connect() as connection:
        dataset = connection.execute(
            "SELECT id FROM datasets WHERE id = %s", (dataset_id,)
        ).fetchone()
        if dataset is None:
            raise HTTPException(status_code=404, detail="Dataset not found.")
        connection.execute(
            """
            UPDATE datasets
            SET name = %s, source = %s, columns_json = %s, record_count = %s
            WHERE id = %s
            """,
            (
                name,
                source,
                Jsonb([str(column) for column in cleaned.columns]),
                len(records),
                dataset_id,
            ),
        )
        connection.execute(
            "DELETE FROM dataset_rows WHERE dataset_id = %s", (dataset_id,)
        )
        with connection.cursor() as cursor:
            cursor.executemany(
                """
                INSERT INTO dataset_rows (dataset_id, row_index, row_data)
                VALUES (%s, %s, %s)
                """,
                [
                    (dataset_id, index, Jsonb(record))
                    for index, record in enumerate(records)
                ],
            )
    return {
        "id": str(dataset_id),
        "name": name,
        "source": source,
        "columns": [str(column) for column in cleaned.columns],
        "record_count": len(records),
        "preview": records[:8],
    }


def get_dataset(dataset_id: uuid.UUID) -> tuple[dict[str, Any], pd.DataFrame]:
    with connect() as connection:
        dataset = connection.execute(
            """
            SELECT id, name, source, columns_json, record_count, created_at
            FROM datasets WHERE id = %s
            """,
            (dataset_id,),
        ).fetchone()
        if dataset is None:
            raise HTTPException(status_code=404, detail="Dataset not found.")
        rows = connection.execute(
            """
            SELECT row_data FROM dataset_rows
            WHERE dataset_id = %s ORDER BY row_index
            """,
            (dataset_id,),
        ).fetchall()
    columns = dataset["columns_json"]
    frame = pd.DataFrame([row["row_data"] for row in rows], columns=columns)
    frame = clean_dataframe(frame)
    dataset["id"] = str(dataset["id"])
    dataset["columns"] = [str(column) for column in frame.columns]
    dataset["created_at"] = dataset["created_at"].isoformat()
    return dataset, frame


def get_designation_merges(dataset_id: uuid.UUID) -> dict[str, str]:
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT source_value, canonical_value
            FROM designation_aliases
            WHERE dataset_id = %s
            """,
            (dataset_id,),
        ).fetchall()
    return {
        row["source_value"]: row["canonical_value"]
        for row in rows
    }


def parse_zoho_report_url(value: str) -> tuple[str, str, str]:
    try:
        parsed = urlparse(value)
        port = parsed.port
    except ValueError as error:
        raise HTTPException(
            status_code=400, detail="Enter a valid public Zoho Forms report URL."
        ) from error
    if (
        parsed.scheme != "https"
        or parsed.hostname != ZOHO_REPORT_HOST
        or port is not None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise HTTPException(
            status_code=400,
            detail="Only public forms.zohopublic.com report links are supported.",
        )
    match = re.fullmatch(
        r"/([A-Za-z0-9_-]+)/report/([A-Za-z0-9_-]+)/reportperma/([A-Za-z0-9_-]+)/?",
        parsed.path,
    )
    if not match:
        raise HTTPException(
            status_code=400, detail="The URL must point to a public Zoho Forms report."
        )
    return match.groups()


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, dict):
        if "Name_First" in value or "Name_Last" in value:
            return ", ".join(
                part
                for part in (
                    _cell_text(value.get("Name_First")),
                    _cell_text(value.get("Name_Last")),
                )
                if part
            )
        return ", ".join(filter(None, (_cell_text(item) for item in value.values())))
    if isinstance(value, list):
        return ", ".join(filter(None, (_cell_text(item) for item in value)))
    return str(value).strip()


async def fetch_zoho_report(url: str) -> tuple[str, pd.DataFrame]:
    portal, report, permalink = parse_zoho_report_url(url)
    endpoint = (
        f"https://{ZOHO_REPORT_HOST}/{portal}/report/{report}/"
        f"reportperma/{permalink}/records"
    )
    records: list[dict[str, Any]] = []
    fields: list[dict[str, Any]] | None = None
    total_records: int | None = None
    report_name = "Zoho Forms report"

    async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
        start_index = 1
        while total_records is None or len(records) < total_records:
            try:
                response = await client.post(
                    endpoint,
                    headers={"Accept": "application/json"},
                    json={
                        "entries": {
                            "range": {
                                "startindex": start_index,
                                "pagesize": ZOHO_PAGE_SIZE,
                            }
                        }
                    },
                )
            except httpx.HTTPError as error:
                raise HTTPException(
                    status_code=502, detail="Unable to reach the Zoho report."
                ) from error
            if response.status_code != 200:
                raise HTTPException(
                    status_code=502,
                    detail=f"Zoho returned HTTP {response.status_code}.",
                )
            try:
                payload = response.json()
                report_info = payload["report"]
                page_records = payload["records"]
                page_total = int(report_info["total_records"])
                page_fields = list(report_info["fields"].values())
            except (ValueError, KeyError, TypeError, AttributeError) as error:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho returned an unexpected report response.",
                ) from error
            if not isinstance(page_records, list) or not page_fields:
                raise HTTPException(
                    status_code=502, detail="Zoho returned an incomplete report."
                )
            if any(not isinstance(record, dict) for record in page_records):
                raise HTTPException(
                    status_code=502, detail="Zoho returned invalid report records."
                )
            if total_records is None:
                total_records = page_total
                fields = page_fields
                returned_name = (
                    report_info.get("display_name")
                    or report_info.get("name")
                    or report_info.get("link_name")
                )
                if isinstance(returned_name, str) and returned_name.strip():
                    report_name = returned_name.strip()
                if total_records < 0:
                    raise HTTPException(
                        status_code=502,
                        detail="Zoho returned an invalid report record count.",
                    )
                if any(
                    not isinstance(field.get("display_name"), str)
                    or not isinstance(field.get("link_name"), str)
                    for field in fields
                    if isinstance(field, dict)
                ) or any(not isinstance(field, dict) for field in fields):
                    raise HTTPException(
                        status_code=502,
                        detail="Zoho returned unusable report column information.",
                    )
                if total_records > MAX_ZOHO_RECORDS:
                    raise HTTPException(
                        status_code=413,
                        detail=f"This report exceeds the {MAX_ZOHO_RECORDS:,}-record import limit.",
                    )
            elif page_total != total_records:
                raise HTTPException(
                    status_code=502,
                    detail="The report changed while it was imported. Please retry.",
                )
            records.extend(page_records)
            if len(records) > total_records:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho returned more records than the report declares.",
                )
            if not page_records and len(records) < total_records:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho returned an incomplete report. Please retry.",
                )
            start_index = len(records) + 1

    if fields is None:
        raise HTTPException(
            status_code=502, detail="Zoho returned an incomplete report."
        )
    columns = [field["display_name"] for field in fields]
    rows = [
        {
            field["display_name"]: _cell_text(record.get(field["link_name"]))
            for field in fields
        }
        for record in records
    ]
    return report_name, pd.DataFrame(rows, columns=columns)


def parse_google_sheet_url(value: str) -> tuple[str, str, bool]:
    try:
        parsed = urlparse(value)
        port = parsed.port
    except ValueError as error:
        raise HTTPException(
            status_code=400, detail="Enter a valid Google Sheets URL."
        ) from error
    if (
        parsed.scheme != "https"
        or parsed.hostname != "docs.google.com"
        or port is not None
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="Only public Google Sheets links are supported.",
        )

    standard = re.fullmatch(
        r"/spreadsheets/d/([A-Za-z0-9_-]+)(?:/(?:edit|view|copy))?/?",
        parsed.path,
    )
    published = re.fullmatch(
        r"/spreadsheets/d/e/([A-Za-z0-9_-]+)/(?:pub|pubhtml)/?",
        parsed.path,
    )
    match = standard or published
    if not match:
        raise HTTPException(
            status_code=400,
            detail="Use a Google Sheets share link or published-to-web link.",
        )

    query = parse_qs(parsed.query)
    fragment = parse_qs(parsed.fragment)
    gid = (query.get("gid") or fragment.get("gid") or ["0"])[0]
    if not re.fullmatch(r"\d{1,20}", gid):
        raise HTTPException(
            status_code=400, detail="The Google Sheets tab ID is invalid."
        )
    return match.group(1), gid, published is not None


async def fetch_google_sheet(
    url: str,
) -> tuple[str, str, bool, str, pd.DataFrame]:
    sheet_id, gid, published = parse_google_sheet_url(url)
    if published:
        endpoint = (
            f"https://docs.google.com/spreadsheets/d/e/{sheet_id}/pub"
            f"?output=csv&gid={gid}"
        )
    else:
        endpoint = (
            f"https://docs.google.com/spreadsheets/d/{sheet_id}/export"
            f"?format=csv&gid={gid}"
        )

    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
            response = await client.get(endpoint)
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to reach the public Google Sheet."
        ) from error

    if response.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=(
                "Google Sheets returned an error. Check that the sheet is "
                "available to anyone with the link."
            ),
        )
    response_host = response.url.host.casefold()
    if (
        response_host not in {"docs.google.com", "drive.google.com"}
        and not response_host.endswith(".googleusercontent.com")
    ):
        raise HTTPException(
            status_code=502,
            detail="Google Sheets redirected to an unsupported host.",
        )
    if len(response.content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Google Sheets imports are limited to 10 MB.",
        )
    if "text/html" in response.headers.get("content-type", "").casefold():
        raise HTTPException(
            status_code=403,
            detail=(
                "This sheet is not publicly readable. Set General access to "
                "Anyone with the link, then try again."
            ),
        )
    try:
        frame = pd.read_csv(io.BytesIO(response.content), keep_default_na=False)
    except (
        UnicodeDecodeError,
        pd.errors.EmptyDataError,
        pd.errors.ParserError,
        ValueError,
    ) as error:
        raise HTTPException(
            status_code=422, detail="Google Sheets did not return usable CSV data."
        ) from error
    if len(frame) > MAX_RECORDS:
        raise HTTPException(
            status_code=413,
            detail=f"Google Sheets imports are limited to {MAX_RECORDS:,} rows.",
        )
    try:
        clean_dataframe(frame)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    sheet_hash = hashlib.sha256(response.content).hexdigest()
    return sheet_id, gid, published, sheet_hash, frame


def parse_google_spreadsheet_url(value: str) -> str:
    value = value.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]+", value):
        return value
    try:
        parsed = urlparse(value)
        port = parsed.port
    except ValueError as error:
        raise HTTPException(
            status_code=400, detail="Enter a valid Google Sheets URL."
        ) from error
    if (
        parsed.scheme != "https"
        or parsed.hostname != "docs.google.com"
        or port is not None
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise HTTPException(
            status_code=400, detail="Use a Google Sheets URL or spreadsheet ID."
        )
    match = re.fullmatch(
        r"/spreadsheets/d/([A-Za-z0-9_-]+)(?:/(?:edit|view|copy))?/?",
        parsed.path,
    )
    if not match:
        raise HTTPException(
            status_code=400,
            detail="Use a Google Sheets share URL, not a published-to-web link.",
        )
    return match.group(1)


async def _google_sheets_api_get(
    client: httpx.AsyncClient,
    access_token: str,
    path: str,
    params: dict[str, str] | None = None,
) -> tuple[dict[str, Any], bytes]:
    try:
        response = await client.get(
            f"{GOOGLE_SHEETS_API_URL}/{path.lstrip('/')}",
            headers={"Authorization": f"Bearer {access_token}"},
            params=params,
        )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to reach the Google Sheets API."
        ) from error
    if response.status_code == 401:
        raise HTTPException(
            status_code=401,
            detail="Google rejected the saved authorization. Reauthorize the Google account.",
        )
    if response.status_code == 403:
        raise HTTPException(
            status_code=403,
            detail="Google denied spreadsheet access. Confirm the authorized account can open the sheet.",
        )
    if response.status_code == 404:
        raise HTTPException(
            status_code=404,
            detail="Google could not find this spreadsheet or worksheet.",
        )
    if response.status_code != 200:
        raise HTTPException(
            status_code=502, detail="Google Sheets could not complete the request."
        )
    if len(response.content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413, detail="Google Sheets imports are limited to 10 MB."
        )
    try:
        payload = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Google Sheets returned an invalid response."
        ) from error
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=502, detail="Google Sheets returned an invalid response."
        )
    return payload, response.content


async def fetch_google_sheet_tabs(
    spreadsheet_id: str, access_token: str
) -> dict[str, Any]:
    encoded_id = quote(spreadsheet_id, safe="")
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
        payload, _ = await _google_sheets_api_get(
            client,
            access_token,
            f"spreadsheets/{encoded_id}",
            params={
                "fields": (
                    "spreadsheetId,properties(title),"
                    "sheets(properties(sheetId,title,index))"
                )
            },
        )
    properties = payload.get("properties")
    raw_sheets = payload.get("sheets")
    if (
        not isinstance(properties, dict)
        or not isinstance(properties.get("title"), str)
        or not isinstance(raw_sheets, list)
    ):
        raise HTTPException(
            status_code=502,
            detail="Google returned incomplete spreadsheet information.",
        )
    sheets = []
    for sheet in raw_sheets:
        sheet_properties = sheet.get("properties") if isinstance(sheet, dict) else None
        if not isinstance(sheet_properties, dict):
            raise HTTPException(
                status_code=502,
                detail="Google returned invalid worksheet information.",
            )
        sheet_id = sheet_properties.get("sheetId")
        title = sheet_properties.get("title")
        if (
            not isinstance(sheet_id, int)
            or isinstance(sheet_id, bool)
            or not isinstance(title, str)
            or not title
        ):
            raise HTTPException(
                status_code=502,
                detail="Google returned invalid worksheet information.",
            )
        sheets.append({"sheet_id": str(sheet_id), "title": title})
    if not sheets:
        raise HTTPException(
            status_code=422, detail="This spreadsheet does not contain any worksheets."
        )
    return {
        "spreadsheet_id": str(payload.get("spreadsheetId") or spreadsheet_id),
        "title": properties["title"],
        "sheets": sheets,
    }


async def fetch_google_sheet_api_dataset(
    spreadsheet_id: str,
    sheet_title: str,
    access_token: str,
) -> tuple[str, pd.DataFrame]:
    escaped_title = sheet_title.replace("'", "''")
    range_name = quote(f"'{escaped_title}'!A:ZZZ", safe="")
    encoded_id = quote(spreadsheet_id, safe="")
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
        payload, content = await _google_sheets_api_get(
            client,
            access_token,
            f"spreadsheets/{encoded_id}/values/{range_name}",
            params={"majorDimension": "ROWS", "valueRenderOption": "FORMATTED_VALUE"},
        )
    values = payload.get("values")
    if not isinstance(values, list) or not values:
        raise HTTPException(
            status_code=422, detail="The selected worksheet does not contain a header row."
        )
    if not isinstance(values[0], list):
        raise HTTPException(
            status_code=502, detail="Google returned invalid worksheet data."
        )
    headers = [str(value).strip() for value in values[0]]
    while headers and not headers[-1]:
        headers.pop()
    if not headers or any(not header for header in headers):
        raise HTTPException(
            status_code=422,
            detail="Add a column name to every populated worksheet column.",
        )
    rows = values[1:]
    if len(rows) > MAX_RECORDS:
        raise HTTPException(
            status_code=413,
            detail=f"Google Sheets imports are limited to {MAX_RECORDS:,} rows.",
        )
    normalized_rows = []
    for row in rows:
        if not isinstance(row, list):
            raise HTTPException(
                status_code=502, detail="Google returned invalid worksheet data."
            )
        if len(row) > len(headers) and any(
            str(value).strip() for value in row[len(headers) :]
        ):
            raise HTTPException(
                status_code=422,
                detail="The worksheet contains values beyond its named columns.",
            )
        normalized_rows.append((row + [""] * len(headers))[: len(headers)])
    frame = pd.DataFrame(normalized_rows, columns=headers)
    try:
        clean_dataframe(frame)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return hashlib.sha256(content).hexdigest(), frame


def _zoho_fernet() -> Fernet:
    key = os.getenv("ZOHO_TOKEN_ENCRYPTION_KEY", "").strip()
    if not key:
        raise HTTPException(
            status_code=503,
            detail="Set ZOHO_TOKEN_ENCRYPTION_KEY in the backend environment.",
        )
    try:
        return Fernet(key.encode())
    except ValueError as error:
        raise HTTPException(
            status_code=503,
            detail="ZOHO_TOKEN_ENCRYPTION_KEY is not a valid Fernet key.",
        ) from error


def _zoho_accounts_url() -> str:
    if ZOHO_DATA_CENTER not in ZOHO_SUPPORTED_DATA_CENTERS:
        raise HTTPException(
            status_code=503,
            detail="ZOHO_DATA_CENTER is not a supported Zoho data center.",
        )
    return f"https://accounts.zoho.{ZOHO_DATA_CENTER}"


def _zoho_default_api_domain() -> str:
    return f"https://www.zohoapis.{ZOHO_DATA_CENTER}"


def _validate_zoho_api_domain(value: str) -> str:
    if not isinstance(value, str):
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid API domain."
        )
    try:
        parsed = urlparse(value)
        port = parsed.port
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid API domain."
        ) from error
    allowed_hosts = {
        f"www.zohoapis.{ZOHO_DATA_CENTER}",
        f"zohoapis.{ZOHO_DATA_CENTER}",
    }
    if (
        parsed.scheme != "https"
        or parsed.hostname not in allowed_hosts
        or port is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise HTTPException(
            status_code=502,
            detail="Zoho returned an API domain that does not match the configured data center.",
        )
    return f"https://{parsed.hostname}"


def zoho_configuration_error() -> str | None:
    if not os.getenv("ZOHO_CLIENT_ID", "").strip() or not os.getenv(
        "ZOHO_CLIENT_SECRET", ""
    ).strip():
        return "Set ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in the backend environment."
    if ZOHO_DATA_CENTER not in ZOHO_SUPPORTED_DATA_CENTERS:
        return "ZOHO_DATA_CENTER is not a supported Zoho data center."
    try:
        _zoho_fernet()
    except HTTPException as error:
        return str(error.detail)
    return None


def zoho_is_configured() -> bool:
    return zoho_configuration_error() is None


def _google_fernet() -> Fernet:
    key = os.getenv("GOOGLE_TOKEN_ENCRYPTION_KEY", "").strip()
    if not key:
        raise HTTPException(
            status_code=503,
            detail="Set GOOGLE_TOKEN_ENCRYPTION_KEY in the backend environment.",
        )
    try:
        return Fernet(key.encode())
    except ValueError as error:
        raise HTTPException(
            status_code=503,
            detail="GOOGLE_TOKEN_ENCRYPTION_KEY is not a valid Fernet key.",
        ) from error


def google_configuration_error() -> str | None:
    if not os.getenv("GOOGLE_CLIENT_ID", "").strip() or not os.getenv(
        "GOOGLE_CLIENT_SECRET", ""
    ).strip():
        return "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the backend environment."
    try:
        _google_fernet()
    except HTTPException as error:
        return str(error.detail)
    return None


def google_is_configured() -> bool:
    return google_configuration_error() is None


async def get_google_access_token() -> str:
    configuration_error = google_configuration_error()
    if configuration_error:
        raise HTTPException(status_code=503, detail=configuration_error)
    with connect() as connection:
        saved = connection.execute(
            """
            SELECT encrypted_refresh_token, encrypted_access_token,
                   access_token_expires_at
            FROM google_connections WHERE id = 1
            """
        ).fetchone()
    if saved is None:
        raise HTTPException(
            status_code=409,
            detail="Authorize a Google account before connecting a spreadsheet.",
        )

    cipher = _google_fernet()
    try:
        refresh_token = cipher.decrypt(
            saved["encrypted_refresh_token"].encode()
        ).decode()
        access_token = cipher.decrypt(
            saved["encrypted_access_token"].encode()
        ).decode()
    except (InvalidToken, UnicodeDecodeError) as error:
        raise HTTPException(
            status_code=503,
            detail="The saved Google token could not be decrypted. Verify the encryption key.",
        ) from error

    now = datetime.now(timezone.utc)
    if saved["access_token_expires_at"] > now + timedelta(seconds=60):
        return access_token

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            response = await client.post(
                "https://oauth2.googleapis.com/token",
                data={
                    "client_id": os.getenv("GOOGLE_CLIENT_ID", ""),
                    "client_secret": os.getenv("GOOGLE_CLIENT_SECRET", ""),
                    "refresh_token": refresh_token,
                    "grant_type": "refresh_token",
                },
            )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to refresh Google authorization."
        ) from error
    try:
        token_data = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token response."
        ) from error
    if (
        response.status_code != 200
        or not isinstance(token_data, dict)
        or not isinstance(token_data.get("access_token"), str)
        or not token_data["access_token"]
    ):
        raise HTTPException(
            status_code=502,
            detail="Google authorization could not be refreshed. Reauthorize the account.",
        )
    try:
        expires_in = int(token_data.get("expires_in", 3600))
    except (TypeError, ValueError) as error:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token expiry."
        ) from error
    if expires_in <= 0:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token expiry."
        )

    access_token = token_data["access_token"]
    with connect() as connection:
        connection.execute(
            """
            UPDATE google_connections
            SET encrypted_access_token = %s,
                access_token_expires_at = %s,
                updated_at = now()
            WHERE id = 1
            """,
            (
                cipher.encrypt(access_token.encode()).decode(),
                now + timedelta(seconds=expires_in),
            ),
        )
    return access_token


async def _zoho_api_get(
    client: httpx.AsyncClient,
    api_domain: str,
    access_token: str,
    path: str,
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    try:
        response = await client.get(
            f"{api_domain}/forms/v1/{path.lstrip('/')}",
            headers={"Authorization": f"Zoho-oauthtoken {access_token}"},
            params=params,
        )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to reach the Zoho Forms API."
        ) from error

    try:
        payload = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Zoho Forms returned an invalid response."
        ) from error
    if response.status_code == 401:
        raise HTTPException(
            status_code=401,
            detail="Zoho denied the request. Reconnect the account and confirm it has form and record read access.",
        )
    if response.status_code != 200 or not isinstance(payload, dict):
        raise HTTPException(
            status_code=502, detail="Zoho Forms could not complete the request."
        )
    if payload.get("status") != "success":
        raise HTTPException(
            status_code=502,
            detail="Zoho Forms returned an API error. Check the form owner's access and authorized scopes.",
        )
    return payload


async def get_zoho_access_token() -> tuple[str, str]:
    configuration_error = zoho_configuration_error()
    if configuration_error:
        raise HTTPException(
            status_code=503, detail=configuration_error
        )
    with connect() as connection:
        saved = connection.execute(
            """
            SELECT data_center, api_domain, encrypted_refresh_token,
                   encrypted_access_token, access_token_expires_at
            FROM zoho_connections WHERE id = 1
            """
        ).fetchone()
    if saved is None:
        raise HTTPException(
            status_code=409, detail="Authorize a Zoho account before connecting a form."
        )
    if saved["data_center"] != ZOHO_DATA_CENTER:
        raise HTTPException(
            status_code=409,
            detail="The Zoho data center changed. Reauthorize the account.",
        )

    cipher = _zoho_fernet()
    try:
        refresh_token = cipher.decrypt(
            saved["encrypted_refresh_token"].encode()
        ).decode()
        access_token = cipher.decrypt(
            saved["encrypted_access_token"].encode()
        ).decode()
    except (InvalidToken, UnicodeDecodeError) as error:
        raise HTTPException(
            status_code=503,
            detail="The saved Zoho token could not be decrypted. Verify the encryption key.",
        ) from error

    api_domain = _validate_zoho_api_domain(saved["api_domain"])
    now = datetime.now(timezone.utc)
    if saved["access_token_expires_at"] > now + timedelta(seconds=60):
        return access_token, api_domain

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            response = await client.post(
                f"{_zoho_accounts_url()}/oauth/v2/token",
                data={
                    "grant_type": "refresh_token",
                    "client_id": os.getenv("ZOHO_CLIENT_ID", ""),
                    "client_secret": os.getenv("ZOHO_CLIENT_SECRET", ""),
                    "refresh_token": refresh_token,
                },
            )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to refresh Zoho authorization."
        ) from error
    try:
        token_data = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token response."
        ) from error
    if (
        response.status_code != 200
        or not isinstance(token_data, dict)
        or not isinstance(token_data.get("access_token"), str)
        or not token_data["access_token"]
    ):
        raise HTTPException(
            status_code=502,
            detail="Zoho authorization could not be refreshed. Reconnect the account.",
        )

    try:
        expires_in = int(token_data.get("expires_in", 3600))
    except (TypeError, ValueError) as error:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token expiry."
        ) from error
    if expires_in <= 0:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token expiry."
        )
    access_token = token_data["access_token"]
    api_domain = _validate_zoho_api_domain(
        token_data.get("api_domain") or api_domain
    )
    with connect() as connection:
        connection.execute(
            """
            UPDATE zoho_connections
            SET api_domain = %s,
                encrypted_access_token = %s,
                access_token_expires_at = %s,
                updated_at = now()
            WHERE id = 1
            """,
            (
                api_domain,
                cipher.encrypt(access_token.encode()).decode(),
                now + timedelta(seconds=expires_in),
            ),
        )
    return access_token, api_domain


async def fetch_zoho_forms() -> list[dict[str, Any]]:
    access_token, api_domain = await get_zoho_access_token()
    forms: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
        page = 1
        while True:
            payload = await _zoho_api_get(
                client,
                api_domain,
                access_token,
                "forms",
                params={"page": page, "limit": ZOHO_PAGE_SIZE},
            )
            data = payload.get("data")
            page_forms = data.get("forms") if isinstance(data, dict) else None
            info = data.get("info") if isinstance(data, dict) else None
            if not isinstance(page_forms, list) or not isinstance(info, dict):
                raise HTTPException(
                    status_code=502, detail="Zoho returned an invalid forms list."
                )
            has_more = info.get("has_more")
            if not isinstance(has_more, bool):
                raise HTTPException(
                    status_code=502, detail="Zoho returned invalid form pagination data."
                )
            if any(not isinstance(form, dict) for form in page_forms):
                raise HTTPException(
                    status_code=502, detail="Zoho returned an invalid form."
                )
            forms.extend(page_forms)
            if not has_more:
                break
            if not page_forms:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho reported more forms without returning any.",
                )
            page += 1
            if page > 10_000:
                raise HTTPException(
                    status_code=502, detail="Zoho returned too many forms to list."
                )
    return forms


async def fetch_zoho_form_dataset(
    form_id: str, access_token: str, api_domain: str
) -> tuple[dict[str, str], pd.DataFrame]:
    if not re.fullmatch(r"\d+", form_id):
        raise HTTPException(status_code=400, detail="The Zoho form ID is invalid.")
    api_domain = _validate_zoho_api_domain(api_domain)
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
        details_payload = await _zoho_api_get(
            client, api_domain, access_token, f"forms/{form_id}"
        )
        data = details_payload.get("data")
        form = data.get("form") if isinstance(data, dict) else None
        if not isinstance(form, dict):
            raise HTTPException(
                status_code=502, detail="Zoho returned invalid form details."
            )

        field_names: dict[str, str] = {"id": "Record ID"}
        system_fields = form.get("system_fields", [])
        if not isinstance(system_fields, list):
            raise HTTPException(
                status_code=502, detail="Zoho returned invalid form field details."
            )
        for field in system_fields:
            if (
                isinstance(field, dict)
                and isinstance(field.get("api_name"), str)
                and isinstance(field.get("display_name"), str)
            ):
                field_names[field["api_name"]] = (
                    field["display_name"].strip() or field["api_name"]
                )
        pages = form.get("pages", [])
        if not isinstance(pages, list):
            raise HTTPException(
                status_code=502, detail="Zoho returned invalid form field details."
            )
        for page_data in pages:
            if not isinstance(page_data, dict):
                raise HTTPException(
                    status_code=502, detail="Zoho returned invalid form field details."
                )
            fields = page_data.get("fields", [])
            if not isinstance(fields, list):
                raise HTTPException(
                    status_code=502, detail="Zoho returned invalid form field details."
                )
            for field in fields:
                if (
                    isinstance(field, dict)
                    and isinstance(field.get("api_name"), str)
                    and isinstance(field.get("display_name"), str)
                ):
                    field_names[field["api_name"]] = (
                        field["display_name"].strip() or field["api_name"]
                    )
                elif not isinstance(field, dict):
                    raise HTTPException(
                        status_code=502,
                        detail="Zoho returned invalid form field details.",
                    )

        records: list[dict[str, Any]] = []
        page = 1
        while True:
            records_payload = await _zoho_api_get(
                client,
                api_domain,
                access_token,
                f"forms/{form_id}/records",
                params={"page": page, "limit": ZOHO_PAGE_SIZE},
            )
            records_data = records_payload.get("data")
            page_records = (
                records_data.get("records")
                if isinstance(records_data, dict)
                else None
            )
            info = (
                records_data.get("info")
                if isinstance(records_data, dict)
                else None
            )
            if not isinstance(page_records, list) or not isinstance(info, dict):
                raise HTTPException(
                    status_code=502, detail="Zoho returned invalid form records."
                )
            has_more = info.get("has_more")
            if not isinstance(has_more, bool):
                raise HTTPException(
                    status_code=502,
                    detail="Zoho returned invalid record pagination data.",
                )
            if len(records) + len(page_records) > MAX_RECORDS:
                raise HTTPException(
                    status_code=413,
                    detail=f"Zoho event dashboards are limited to {MAX_RECORDS:,} records.",
                )
            if any(not isinstance(record, dict) for record in page_records):
                raise HTTPException(
                    status_code=502, detail="Zoho returned an invalid record."
                )
            records.extend(page_records)
            if not has_more:
                break
            if not page_records:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho reported more records without returning any.",
                )
            page += 1
            if page > 10_000:
                raise HTTPException(
                    status_code=502,
                    detail="Zoho returned too many pages of form records.",
                )

    api_columns = list(field_names)
    for record in records:
        for api_name in record:
            if api_name not in field_names:
                field_names[api_name] = api_name
                api_columns.append(api_name)

    column_names: dict[str, str] = {}
    used_labels: set[str] = set()
    for api_name in api_columns:
        base_label = field_names[api_name]
        label = base_label
        if label in used_labels:
            label = f"{base_label} ({api_name})"
            suffix = 2
            while label in used_labels:
                label = f"{base_label} ({api_name} {suffix})"
                suffix += 1
        used_labels.add(label)
        column_names[api_name] = label
    rows = [
        {
            column_names[api_name]: _cell_text(record.get(api_name))
            for api_name in api_columns
        }
        for record in records
    ]
    form_info = {
        "id": form_id,
        "api_name": str(form.get("api_name") or ""),
        "display_name": str(
            form.get("display_name") or form.get("api_name") or "Zoho Form"
        ),
    }
    return form_info, pd.DataFrame(rows, columns=list(column_names.values()))


def serialize_event(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "title": row["title"],
        "event_date": (
            row["event_date"].isoformat() if row["event_date"] is not None else None
        ),
        "location": row["location"],
        "description": row["description"],
        "google_sheet_url": row["google_sheet_url"],
        "google_sheet_tab_name": row.get("google_sheet_tab_name"),
        "google_sheet_auth": bool(row.get("google_sheet_auth", False)),
        "zoho_form_id": row.get("zoho_form_id"),
        "zoho_form_name": row.get("zoho_form_name"),
        "source_type": (
            "zoho"
            if row.get("zoho_form_id")
            else "google_sheet"
            if row["google_sheet_url"]
            else None
        ),
        "dataset_id": (
            str(row["dataset_id"]) if row["dataset_id"] is not None else None
        ),
        "last_synced_at": (
            row["last_synced_at"].isoformat()
            if row["last_synced_at"] is not None
            else None
        ),
        "last_sync_error": row["last_sync_error"],
        "created_at": row["created_at"].isoformat(),
    }


def get_event(event_id: uuid.UUID) -> dict[str, Any]:
    with connect() as connection:
        row = connection.execute(
            """
            SELECT id, title, event_date, location, description,
                   google_sheet_url, google_sheet_id, google_sheet_gid,
                   google_sheet_tab_name, google_sheet_auth,
                   google_sheet_published, google_sheet_hash, zoho_form_id,
                   zoho_form_api_name, zoho_form_name, zoho_form_hash, dataset_id,
                   last_synced_at, last_sync_error, created_at
            FROM events WHERE id = %s
            """,
            (event_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Event not found.")
    return row


async def sync_event_sheet(
    event_id: uuid.UUID, requested_url: str | None = None
) -> dict[str, Any]:
    event = get_event(event_id)
    sheet_url = requested_url or event["google_sheet_url"]
    if not sheet_url:
        raise HTTPException(
            status_code=409, detail="Connect a public Google Sheet first."
        )

    try:
        sheet_id, gid, published, sheet_hash, frame = await fetch_google_sheet(
            sheet_url
        )
        dataset_id = event["dataset_id"]
        data_changed = (
            dataset_id is None or sheet_hash != event["google_sheet_hash"]
        )
        if data_changed:
            if dataset_id is None:
                dataset = persist_dataset(event["title"], "Google Sheet", frame)
                dataset_id = uuid.UUID(dataset["id"])
            else:
                replace_dataset_rows(
                    dataset_id, event["title"], frame, source="Google Sheet"
                )

        with connect() as connection:
            connection.execute(
                """
                UPDATE events
                SET google_sheet_url = %s,
                    google_sheet_id = %s,
                    google_sheet_gid = %s,
                    google_sheet_tab_name = NULL,
                    google_sheet_auth = FALSE,
                    google_sheet_published = %s,
                    google_sheet_hash = %s,
                    zoho_form_id = NULL,
                    zoho_form_api_name = NULL,
                    zoho_form_name = NULL,
                    zoho_form_hash = NULL,
                    dataset_id = %s,
                    last_synced_at = now(),
                    last_sync_error = NULL
                WHERE id = %s
                """,
                (
                    sheet_url,
                    sheet_id,
                    gid,
                    published,
                    sheet_hash,
                    dataset_id,
                    event_id,
                ),
            )
        return {
            "event": serialize_event(get_event(event_id)),
            "data_changed": data_changed,
        }
    except (HTTPException, ValueError) as error:
        error_detail = (
            error.detail if isinstance(error, HTTPException) else str(error)
        )
        with connect() as connection:
            connection.execute(
                "UPDATE events SET last_sync_error = %s WHERE id = %s",
                (str(error_detail), event_id),
            )
        raise


async def sync_google_sheets_api_event(
    event_id: uuid.UUID,
    requested_url: str | None = None,
    requested_sheet_id: str | None = None,
) -> dict[str, Any]:
    event = get_event(event_id)
    sheet_url = requested_url or event["google_sheet_url"]
    if not sheet_url:
        raise HTTPException(
            status_code=409, detail="Connect a Google spreadsheet first."
        )

    try:
        spreadsheet_id = parse_google_spreadsheet_url(sheet_url)
        access_token = await get_google_access_token()
        if requested_sheet_id is not None:
            if not re.fullmatch(r"\d{1,20}", requested_sheet_id):
                raise HTTPException(
                    status_code=400, detail="The Google worksheet ID is invalid."
                )
            spreadsheet = await fetch_google_sheet_tabs(
                spreadsheet_id, access_token
            )
            selected_sheet = next(
                (
                    sheet
                    for sheet in spreadsheet["sheets"]
                    if sheet["sheet_id"] == requested_sheet_id
                ),
                None,
            )
            if selected_sheet is None:
                raise HTTPException(
                    status_code=400,
                    detail="Choose a worksheet from the selected spreadsheet.",
                )
            sheet_title = selected_sheet["title"]
        else:
            if event.get("google_sheet_id") != spreadsheet_id:
                raise HTTPException(
                    status_code=409,
                    detail="Reload the worksheet list for this spreadsheet.",
                )
            requested_sheet_id = str(event.get("google_sheet_gid") or "")
            sheet_title = event.get("google_sheet_tab_name")
            if not requested_sheet_id or not sheet_title:
                raise HTTPException(
                    status_code=409,
                    detail="Choose a worksheet before syncing this spreadsheet.",
                )

        sheet_hash, frame = await fetch_google_sheet_api_dataset(
            spreadsheet_id, sheet_title, access_token
        )
        cleaned_frame = clean_dataframe(frame)
        dataset_id = event["dataset_id"]
        source_changed = (
            not event.get("google_sheet_auth")
            or event.get("google_sheet_id") != spreadsheet_id
            or str(event.get("google_sheet_gid") or "") != requested_sheet_id
        )
        data_changed = (
            dataset_id is None
            or sheet_hash != event.get("google_sheet_hash")
            or source_changed
        )
        if data_changed:
            if dataset_id is None:
                dataset = persist_dataset(
                    event["title"], "Google Sheets API", cleaned_frame
                )
                dataset_id = uuid.UUID(dataset["id"])
            else:
                replace_dataset_rows(
                    dataset_id,
                    event["title"],
                    cleaned_frame,
                    source="Google Sheets API",
                )

        with connect() as connection:
            if source_changed and event.get("dataset_id") is not None:
                connection.execute(
                    "DELETE FROM designation_aliases WHERE dataset_id = %s",
                    (event["dataset_id"],),
                )
            connection.execute(
                """
                UPDATE events
                SET google_sheet_url = %s,
                    google_sheet_id = %s,
                    google_sheet_gid = %s,
                    google_sheet_tab_name = %s,
                    google_sheet_published = FALSE,
                    google_sheet_auth = TRUE,
                    google_sheet_hash = %s,
                    zoho_form_id = NULL,
                    zoho_form_api_name = NULL,
                    zoho_form_name = NULL,
                    zoho_form_hash = NULL,
                    dataset_id = %s,
                    last_synced_at = now(),
                    last_sync_error = NULL
                WHERE id = %s
                """,
                (
                    sheet_url,
                    spreadsheet_id,
                    requested_sheet_id,
                    sheet_title,
                    sheet_hash,
                    dataset_id,
                    event_id,
                ),
            )
        return {
            "event": serialize_event(get_event(event_id)),
            "data_changed": data_changed,
        }
    except (HTTPException, ValueError) as error:
        error_detail = (
            error.detail if isinstance(error, HTTPException) else str(error)
        )
        with connect() as connection:
            connection.execute(
                "UPDATE events SET last_sync_error = %s WHERE id = %s",
                (str(error_detail), event_id),
            )
        raise


async def sync_zoho_event(
    event_id: uuid.UUID, requested_form_id: str | None = None
) -> dict[str, Any]:
    event = get_event(event_id)
    form_id = requested_form_id or event.get("zoho_form_id")
    if not form_id:
        raise HTTPException(status_code=409, detail="Choose a Zoho form first.")
    if not re.fullmatch(r"\d+", form_id):
        raise HTTPException(status_code=400, detail="The Zoho form ID is invalid.")

    try:
        access_token, api_domain = await get_zoho_access_token()
        form_info, frame = await fetch_zoho_form_dataset(
            form_id, access_token, api_domain
        )
        cleaned_frame = clean_dataframe(frame)
        normalized_records = dataframe_records(cleaned_frame)
        form_hash = hashlib.sha256(
            json.dumps(
                {
                    "columns": [str(column) for column in cleaned_frame.columns],
                    "records": normalized_records,
                },
                sort_keys=True,
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode()
        ).hexdigest()

        dataset_id = event["dataset_id"]
        data_changed = dataset_id is None or form_hash != event.get("zoho_form_hash")
        if data_changed:
            if dataset_id is None:
                dataset = persist_dataset(
                    event["title"], "Zoho Forms", cleaned_frame
                )
                dataset_id = uuid.UUID(dataset["id"])
            else:
                replace_dataset_rows(
                    dataset_id,
                    event["title"],
                    cleaned_frame,
                    source="Zoho Forms",
                )

        with connect() as connection:
            if dataset_id is not None and event.get("zoho_form_id") != form_id:
                connection.execute(
                    "DELETE FROM designation_aliases WHERE dataset_id = %s",
                    (dataset_id,),
                )
            connection.execute(
                """
                UPDATE events
                SET google_sheet_url = NULL,
                    google_sheet_id = NULL,
                    google_sheet_gid = NULL,
                    google_sheet_tab_name = NULL,
                    google_sheet_published = FALSE,
                    google_sheet_auth = FALSE,
                    google_sheet_hash = NULL,
                    zoho_form_id = %s,
                    zoho_form_api_name = %s,
                    zoho_form_name = %s,
                    zoho_form_hash = %s,
                    dataset_id = %s,
                    last_synced_at = now(),
                    last_sync_error = NULL
                WHERE id = %s
                """,
                (
                    form_id,
                    form_info["api_name"],
                    form_info["display_name"],
                    form_hash,
                    dataset_id,
                    event_id,
                ),
            )
        return {
            "event": serialize_event(get_event(event_id)),
            "data_changed": data_changed,
        }
    except (HTTPException, ValueError) as error:
        error_detail = (
            error.detail if isinstance(error, HTTPException) else str(error)
        )
        with connect() as connection:
            connection.execute(
                "UPDATE events SET last_sync_error = %s WHERE id = %s",
                (str(error_detail), event_id),
            )
        raise


@app.get("/api/health")
def health() -> dict[str, str]:
    try:
        with connect() as connection:
            connection.execute("SELECT 1")
    except psycopg.Error as error:
        raise HTTPException(status_code=503, detail="PostgreSQL is unavailable.") from error
    return {"status": "ok", "database": "ok"}


@app.get("/api/datasets")
def list_datasets() -> list[dict[str, Any]]:
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT id, name, source, columns_json, record_count, created_at
            FROM datasets ORDER BY created_at DESC
            """
        ).fetchall()
        datasets = []
        for row in rows:
            preview = connection.execute(
                """
                SELECT row_data FROM dataset_rows
                WHERE dataset_id = %s ORDER BY row_index LIMIT 8
                """,
                (row["id"],),
            ).fetchall()
            datasets.append(
                {
                    "id": str(row["id"]),
                    "name": row["name"],
                    "source": row["source"],
                    "columns": row["columns_json"],
                    "record_count": row["record_count"],
                    "created_at": row["created_at"].isoformat(),
                    "preview": [item["row_data"] for item in preview],
                }
            )
    return datasets


@app.get("/api/events")
def list_events() -> list[dict[str, Any]]:
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT id, title, event_date, location, description,
                   google_sheet_url, google_sheet_id, google_sheet_gid,
                   google_sheet_published, google_sheet_hash, google_sheet_tab_name,
                   google_sheet_auth, zoho_form_id,
                   zoho_form_api_name, zoho_form_name, zoho_form_hash, dataset_id,
                   last_synced_at, last_sync_error, created_at
            FROM events
            ORDER BY created_at DESC
            """
        ).fetchall()
    return [serialize_event(row) for row in rows]


@app.post("/api/events", status_code=201)
def create_event(request: EventCreateRequest) -> dict[str, Any]:
    title = request.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Enter an event name.")
    event_id = uuid.uuid4()
    with connect() as connection:
        row = connection.execute(
            """
            INSERT INTO events (id, title, event_date, location, description)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id, title, event_date, location, description,
                      google_sheet_url, google_sheet_id, google_sheet_gid,
                      google_sheet_published, google_sheet_hash, zoho_form_id,
                      zoho_form_api_name, zoho_form_name, zoho_form_hash, dataset_id,
                      last_synced_at, last_sync_error, created_at
            """,
            (
                event_id,
                title,
                request.event_date,
                request.location.strip(),
                request.description.strip(),
            ),
        ).fetchone()
    return serialize_event(row)


@app.get("/api/events/{event_id}")
def event_detail(event_id: uuid.UUID) -> dict[str, Any]:
    return serialize_event(get_event(event_id))


@app.delete("/api/events/{event_id}", status_code=204)
def delete_event(event_id: uuid.UUID):
    with connect() as connection:
        row = connection.execute(
            "SELECT id, dataset_id FROM events WHERE id = %s", (event_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Event not found.")
        dataset_id = row["dataset_id"]
        if dataset_id is not None:
            connection.execute(
                "DELETE FROM dataset_rows WHERE dataset_id = %s", (dataset_id,)
            )
            connection.execute(
                "DELETE FROM designation_aliases WHERE dataset_id = %s",
                (dataset_id,),
            )
            connection.execute(
                "DELETE FROM datasets WHERE id = %s", (dataset_id,)
            )
        connection.execute("DELETE FROM events WHERE id = %s", (event_id,))


@app.get("/api/google/status")
def google_status() -> dict[str, Any]:
    with connect() as connection:
        saved = connection.execute(
            "SELECT connected_at FROM google_connections WHERE id = 1"
        ).fetchone()
    configuration_error = google_configuration_error()
    configured = configuration_error is None
    return {
        "configured": configured,
        "configuration_error": configuration_error,
        "connected": bool(saved and configured),
        "connected_at": (
            saved["connected_at"].isoformat()
            if saved and saved["connected_at"] is not None
            else None
        ),
    }


@app.get("/api/google/authorize")
def authorize_google(event_id: uuid.UUID) -> RedirectResponse:
    configuration_error = google_configuration_error()
    if configuration_error:
        raise HTTPException(status_code=503, detail=configuration_error)
    get_event(event_id)
    state = secrets.token_urlsafe(32)
    with connect() as connection:
        connection.execute("DELETE FROM google_oauth_states WHERE expires_at <= now()")
        connection.execute(
            """
            INSERT INTO google_oauth_states (state, event_id, expires_at)
            VALUES (%s, %s, now() + interval '10 minutes')
            """,
            (state, event_id),
        )
    params = urlencode(
        {
            "client_id": os.getenv("GOOGLE_CLIENT_ID", ""),
            "redirect_uri": GOOGLE_REDIRECT_URI,
            "response_type": "code",
            "scope": GOOGLE_OAUTH_SCOPES,
            "access_type": "offline",
            "prompt": "consent",
            "include_granted_scopes": "true",
            "state": state,
        }
    )
    return RedirectResponse(
        f"https://accounts.google.com/o/oauth2/v2/auth?{params}",
        status_code=302,
    )


@app.get("/api/google/oauth/callback")
async def google_oauth_callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    if not state:
        raise HTTPException(status_code=400, detail="Google OAuth state is missing.")
    with connect() as connection:
        saved_state = connection.execute(
            """
            DELETE FROM google_oauth_states
            WHERE state = %s AND expires_at > now()
            RETURNING event_id
            """,
            (state,),
        ).fetchone()
    if saved_state is None:
        raise HTTPException(
            status_code=400,
            detail="Google authorization expired or the state could not be verified.",
        )
    event_id = saved_state["event_id"]
    if error or not code:
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?google=denied",
            status_code=303,
        )
    if not google_is_configured():
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?google=error",
            status_code=303,
        )

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            response = await client.post(
                "https://oauth2.googleapis.com/token",
                data={
                    "client_id": os.getenv("GOOGLE_CLIENT_ID", ""),
                    "client_secret": os.getenv("GOOGLE_CLIENT_SECRET", ""),
                    "redirect_uri": GOOGLE_REDIRECT_URI,
                    "grant_type": "authorization_code",
                    "code": code,
                },
            )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to complete Google authorization."
        ) from error
    try:
        token_data = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token response."
        ) from error
    if (
        response.status_code != 200
        or not isinstance(token_data, dict)
        or not isinstance(token_data.get("access_token"), str)
        or not token_data["access_token"]
    ):
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?google=error",
            status_code=303,
        )
    try:
        expires_in = int(token_data.get("expires_in", 3600))
    except (TypeError, ValueError) as error:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token expiry."
        ) from error
    if expires_in <= 0:
        raise HTTPException(
            status_code=502, detail="Google returned an invalid token expiry."
        )

    cipher = _google_fernet()
    refresh_token = token_data.get("refresh_token")
    if isinstance(refresh_token, str) and refresh_token:
        encrypted_refresh_token = cipher.encrypt(refresh_token.encode()).decode()
    else:
        with connect() as connection:
            saved_connection = connection.execute(
                "SELECT encrypted_refresh_token FROM google_connections WHERE id = 1"
            ).fetchone()
        if saved_connection is None:
            return RedirectResponse(
                f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?google=error",
                status_code=303,
            )
        encrypted_refresh_token = saved_connection["encrypted_refresh_token"]

    now = datetime.now(timezone.utc)
    with connect() as connection:
        connection.execute(
            """
            INSERT INTO google_connections (
                id, encrypted_refresh_token, encrypted_access_token,
                access_token_expires_at
            )
            VALUES (1, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
                encrypted_access_token = EXCLUDED.encrypted_access_token,
                access_token_expires_at = EXCLUDED.access_token_expires_at,
                updated_at = now()
            """,
            (
                encrypted_refresh_token,
                cipher.encrypt(token_data["access_token"].encode()).decode(),
                now + timedelta(seconds=expires_in),
            ),
        )
    return RedirectResponse(
        f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?google=connected",
        status_code=303,
    )


@app.post("/api/google/spreadsheets")
async def list_google_spreadsheet_tabs(
    request: GoogleSheetMetadataRequest,
) -> dict[str, Any]:
    spreadsheet_id = parse_google_spreadsheet_url(request.url)
    access_token = await get_google_access_token()
    return await fetch_google_sheet_tabs(spreadsheet_id, access_token)


@app.get("/api/zoho/status")
def zoho_status() -> dict[str, Any]:
    with connect() as connection:
        saved = connection.execute(
            "SELECT connected_at FROM zoho_connections WHERE id = 1"
        ).fetchone()
    configuration_error = zoho_configuration_error()
    configured = configuration_error is None
    return {
        "configured": configured,
        "configuration_error": configuration_error,
        "connected": bool(saved and configured),
        "data_center": ZOHO_DATA_CENTER,
        "connected_at": (
            saved["connected_at"].isoformat()
            if saved and saved["connected_at"] is not None
            else None
        ),
    }


@app.get("/api/zoho/authorize")
def authorize_zoho(event_id: uuid.UUID) -> RedirectResponse:
    configuration_error = zoho_configuration_error()
    if configuration_error:
        raise HTTPException(
            status_code=503, detail=configuration_error
        )
    get_event(event_id)
    state = secrets.token_urlsafe(32)
    with connect() as connection:
        connection.execute("DELETE FROM zoho_oauth_states WHERE expires_at <= now()")
        connection.execute(
            """
            INSERT INTO zoho_oauth_states (state, event_id, expires_at)
            VALUES (%s, %s, now() + interval '10 minutes')
            """,
            (state, event_id),
        )
    params = urlencode(
        {
            "scope": ZOHO_OAUTH_SCOPES,
            "client_id": os.getenv("ZOHO_CLIENT_ID", ""),
            "response_type": "code",
            "state": state,
            "access_type": "offline",
            "prompt": "consent",
            "redirect_uri": ZOHO_REDIRECT_URI,
        }
    )
    return RedirectResponse(
        f"{_zoho_accounts_url()}/oauth/v2/auth?{params}",
        status_code=302,
    )


@app.get("/api/zoho/oauth/callback")
async def zoho_oauth_callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    if not state:
        raise HTTPException(status_code=400, detail="Zoho OAuth state is missing.")
    with connect() as connection:
        saved_state = connection.execute(
            """
            DELETE FROM zoho_oauth_states
            WHERE state = %s AND expires_at > now()
            RETURNING event_id
            """,
            (state,),
        ).fetchone()
    if saved_state is None:
        raise HTTPException(
            status_code=400,
            detail="Zoho authorization expired or the state could not be verified.",
        )
    event_id = saved_state["event_id"]
    if error or not code:
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?zoho=denied",
            status_code=303,
        )
    if not zoho_is_configured():
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?zoho=error",
            status_code=303,
        )

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            response = await client.post(
                f"{_zoho_accounts_url()}/oauth/v2/token",
                data={
                    "grant_type": "authorization_code",
                    "client_id": os.getenv("ZOHO_CLIENT_ID", ""),
                    "client_secret": os.getenv("ZOHO_CLIENT_SECRET", ""),
                    "redirect_uri": ZOHO_REDIRECT_URI,
                    "code": code,
                },
            )
    except httpx.HTTPError as error:
        raise HTTPException(
            status_code=502, detail="Unable to complete Zoho authorization."
        ) from error
    try:
        token_data = response.json()
    except ValueError as error:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token response."
        ) from error
    if (
        response.status_code != 200
        or not isinstance(token_data, dict)
        or not isinstance(token_data.get("access_token"), str)
        or not token_data["access_token"]
        or not isinstance(token_data.get("refresh_token"), str)
        or not token_data["refresh_token"]
    ):
        return RedirectResponse(
            f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?zoho=error",
            status_code=303,
        )
    try:
        expires_in = int(token_data.get("expires_in", 3600))
    except (TypeError, ValueError) as error:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token expiry."
        ) from error
    if expires_in <= 0:
        raise HTTPException(
            status_code=502, detail="Zoho returned an invalid token expiry."
        )

    api_domain = _validate_zoho_api_domain(
        token_data.get("api_domain") or _zoho_default_api_domain()
    )
    now = datetime.now(timezone.utc)
    cipher = _zoho_fernet()
    with connect() as connection:
        connection.execute(
            """
            INSERT INTO zoho_connections (
                id, data_center, api_domain, encrypted_refresh_token,
                encrypted_access_token, access_token_expires_at
            )
            VALUES (1, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
                data_center = EXCLUDED.data_center,
                api_domain = EXCLUDED.api_domain,
                encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
                encrypted_access_token = EXCLUDED.encrypted_access_token,
                access_token_expires_at = EXCLUDED.access_token_expires_at,
                updated_at = now()
            """,
            (
                ZOHO_DATA_CENTER,
                api_domain,
                cipher.encrypt(token_data["refresh_token"].encode()).decode(),
                cipher.encrypt(token_data["access_token"].encode()).decode(),
                now + timedelta(seconds=expires_in),
            ),
        )
    return RedirectResponse(
        f"{CLIENT_ORIGIN.rstrip('/')}/events/{event_id}?zoho=connected",
        status_code=303,
    )


@app.get("/api/zoho/forms")
async def list_zoho_forms() -> dict[str, list[dict[str, Any]]]:
    forms = await fetch_zoho_forms()
    return {"forms": forms}


@app.post("/api/events/{event_id}/google-sheet")
async def connect_google_sheet(
    event_id: uuid.UUID, request: GoogleSheetConnectRequest
) -> dict[str, Any]:
    result = await sync_event_sheet(event_id, request.url.strip())
    return result


@app.post("/api/events/{event_id}/google-sheet-api")
async def connect_google_sheet_api(
    event_id: uuid.UUID, request: GoogleApiSheetConnectRequest
) -> dict[str, Any]:
    return await sync_google_sheets_api_event(
        event_id, request.url.strip(), request.sheet_id.strip()
    )


@app.post("/api/events/{event_id}/zoho-form")
async def connect_zoho_form(
    event_id: uuid.UUID, request: ZohoFormConnectRequest
) -> dict[str, Any]:
    return await sync_zoho_event(event_id, request.form_id.strip())


@app.post("/api/events/{event_id}/sync")
async def sync_event_data(event_id: uuid.UUID) -> dict[str, Any]:
    event = get_event(event_id)
    if event.get("zoho_form_id"):
        return await sync_zoho_event(event_id)
    if event.get("google_sheet_auth"):
        return await sync_google_sheets_api_event(event_id)
    return await sync_event_sheet(event_id)


@app.post("/api/import/file")
async def import_file(file: UploadFile = File(...)) -> dict[str, Any]:
    filename = file.filename or ""
    extension = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if extension not in {"csv", "xlsx"}:
        raise HTTPException(status_code=400, detail="Choose a CSV or XLSX file.")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File uploads are limited to 10 MB.")
    if not content:
        raise HTTPException(status_code=400, detail="The selected file is empty.")

    try:
        if extension == "csv":
            frames: dict[str, pd.DataFrame] = {
                filename: pd.read_csv(
                    io.BytesIO(content),
                    encoding="utf-8-sig",
                    keep_default_na=False,
                )
            }
        else:
            frames = pd.read_excel(
                io.BytesIO(content), sheet_name=None, engine="openpyxl"
            )
    except (
        UnicodeDecodeError,
        pd.errors.EmptyDataError,
        pd.errors.ParserError,
        ValueError,
        OSError,
    ) as error:
        raise HTTPException(
            status_code=400, detail=f"Could not read the spreadsheet: {error}"
        ) from error
    if not frames:
        raise HTTPException(
            status_code=400, detail="The file contains no readable worksheets."
        )

    sheets = []
    for sheet_name, frame in frames.items():
        try:
            sheets.append(persist_dataset(sheet_name, "Spreadsheet file", frame))
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
    return {"sheets": sheets}


@app.post("/api/import/zoho-report")
async def import_zoho_report(payload: dict[str, Any]) -> dict[str, Any]:
    report_url = payload.get("url")
    if not isinstance(report_url, str) or not report_url.strip():
        raise HTTPException(status_code=400, detail="Enter a public Zoho report URL.")
    name, frame = await fetch_zoho_report(report_url.strip())
    report = persist_dataset(name, "Zoho public report", frame)
    return {"dataset": report}


@app.post("/api/datasets/{dataset_id}/analytics")
def analytics(
    dataset_id: uuid.UUID, request: AnalysisRequest
) -> dict[str, Any]:
    dataset, frame = get_dataset(dataset_id)
    aliases = get_designation_merges(dataset_id)
    designation_column = _find_column(
        frame, ("designation", "job title", "role")
    )
    if aliases:
        try:
            updates: dict[str, Any] = {}
            if (
                request.filter_column == designation_column
                and request.filter_value not in (None, "(Not provided)")
            ):
                updates["filter_value"] = _resolve_designation(
                    request.filter_value.strip(), aliases
                )
            if (
                designation_column in request.filters
                and request.filters[designation_column] != "(Not provided)"
            ):
                filters = dict(request.filters)
                filters[designation_column] = _resolve_designation(
                    filters[designation_column].strip(), aliases
                )
                updates["filters"] = filters
            if updates:
                request = request.model_copy(update=updates)
        except ValueError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
    frame = _apply_designation_aliases(frame, aliases)
    try:
        result = build_analytics(frame, request)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return {"dataset": dataset, **result}


@app.get("/api/datasets/{dataset_id}")
def dataset_detail(dataset_id: uuid.UUID) -> dict[str, Any]:
    dataset, frame = get_dataset(dataset_id)
    dataset["preview"] = dataframe_records(frame.head(8))
    return dataset


@app.get("/api/datasets/{dataset_id}/registration-summary")
def registration_summary(dataset_id: uuid.UUID) -> dict[str, Any]:
    _, frame = get_dataset(dataset_id)
    return build_registration_summary(frame)


@app.get("/api/datasets/{dataset_id}/attendance")
def dataset_attendance(dataset_id: uuid.UUID) -> dict[str, Any]:
    _, frame = get_dataset(dataset_id)
    return build_attendance_report(frame)


@app.get("/api/datasets/{dataset_id}/designation-merges")
def designation_merge_options(dataset_id: uuid.UUID) -> dict[str, Any]:
    _, frame = get_dataset(dataset_id)
    return build_designation_merge_report(
        frame, get_designation_merges(dataset_id)
    )


@app.post("/api/datasets/{dataset_id}/designation-merges")
def merge_designation(
    dataset_id: uuid.UUID, request: DesignationMergeRequest
) -> dict[str, Any]:
    _, frame = get_dataset(dataset_id)
    column = _find_column(frame, ("designation", "job title", "role"))
    if not column:
        raise HTTPException(
            status_code=422, detail="This dataset has no designation column."
        )
    source_value = request.source_value.strip()
    canonical_value = request.canonical_value.strip()
    if not source_value or not canonical_value:
        raise HTTPException(
            status_code=422, detail="Choose both designation values to merge."
        )
    values = set(
        frame[column].dropna().astype("string").str.strip().tolist()
    )
    values.discard("")
    if source_value not in values or canonical_value not in values:
        raise HTTPException(
            status_code=422,
            detail="Both designation values must exist in the selected dataset.",
        )

    aliases = get_designation_merges(dataset_id)
    try:
        updated_aliases = _merged_designation_aliases(
            aliases, source_value, canonical_value
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error

    with connect() as connection:
        for source, canonical in updated_aliases.items():
            if aliases.get(source) == canonical:
                continue
            connection.execute(
                """
                INSERT INTO designation_aliases
                    (dataset_id, source_value, canonical_value)
                VALUES (%s, %s, %s)
                ON CONFLICT (dataset_id, source_value)
                DO UPDATE SET canonical_value = EXCLUDED.canonical_value
                """,
                (dataset_id, source, canonical),
            )
    return build_designation_merge_report(
        frame, get_designation_merges(dataset_id)
    )


@app.post("/api/datasets/{dataset_id}/designation-merges/undo")
def undo_designation_merge(
    dataset_id: uuid.UUID, request: DesignationMergeUndoRequest
) -> dict[str, Any]:
    source_value = request.source_value.strip()
    aliases = get_designation_merges(dataset_id)
    if source_value not in aliases:
        raise HTTPException(status_code=404, detail="Designation merge not found.")

    with connect() as connection:
        connection.execute(
            """
            DELETE FROM designation_aliases
            WHERE dataset_id = %s AND source_value = %s
            """,
            (dataset_id, source_value),
        )
    _, frame = get_dataset(dataset_id)
    return build_designation_merge_report(
        frame, get_designation_merges(dataset_id)
    )
