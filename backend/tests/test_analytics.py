import asyncio
import unittest
import uuid
from unittest.mock import patch

import httpx
import pandas as pd
from fastapi import HTTPException
from psycopg.types.json import Jsonb

import app as service
from app import (
    AnalysisRequest,
    build_analytics,
    build_attendance_report,
    build_designation_merge_report,
    build_registration_summary,
    clean_dataframe,
    dataframe_records,
    fetch_google_sheet,
    fetch_google_sheet_api_dataset,
    fetch_google_sheet_tabs,
    fetch_zoho_form_dataset,
    parse_google_spreadsheet_url,
    parse_google_sheet_url,
    sync_google_sheets_api_event,
    sync_zoho_event,
    sync_event_sheet,
)


class AnalyticsTests(unittest.TestCase):
    def test_cleaning_trims_text_and_normalizes_blank_cells(self) -> None:
        source = pd.DataFrame(
            {" Name ": ["  Ada Lovelace  ", "   "], "Score": [1, None]}
        )

        cleaned = clean_dataframe(source)

        self.assertEqual(list(cleaned.columns), ["Name", "Score"])
        self.assertEqual(cleaned.iloc[0]["Name"], "Ada Lovelace")
        self.assertTrue(pd.isna(cleaned.iloc[1]["Name"]))
        self.assertIsNone(dataframe_records(cleaned)[1]["Name"])

    def test_cleaning_removes_commas_from_name_fields_only(self) -> None:
        source = pd.DataFrame(
            {
                "Full Name": ["Doe, Jane", "Smith,John"],
                "Campus": ["North, West", "South"],
            }
        )

        cleaned = clean_dataframe(source)

        self.assertEqual(cleaned["Full Name"].tolist(), ["Doe Jane", "Smith John"])
        self.assertEqual(cleaned["Campus"].tolist(), ["North, West", "South"])

    def test_google_sheet_share_url_extracts_sheet_and_tab(self) -> None:
        parsed = parse_google_sheet_url(
            "https://docs.google.com/spreadsheets/d/sheet_123/edit?gid=42"
        )

        self.assertEqual(parsed, ("sheet_123", "42", False))

    def test_google_sheet_published_url_extracts_published_id(self) -> None:
        parsed = parse_google_sheet_url(
            "https://docs.google.com/spreadsheets/d/e/published_123/pubhtml?gid=7"
        )

        self.assertEqual(parsed, ("published_123", "7", True))

    def test_google_sheet_url_rejects_non_google_hosts(self) -> None:
        with self.assertRaises(HTTPException):
            parse_google_sheet_url("https://example.com/spreadsheets/d/sheet/edit")

    def test_google_api_sheet_url_accepts_share_links_and_rejects_published_links(self) -> None:
        self.assertEqual(
            parse_google_spreadsheet_url(
                "https://docs.google.com/spreadsheets/d/sheet_123/edit?gid=42"
            ),
            "sheet_123",
        )
        with self.assertRaises(HTTPException):
            parse_google_spreadsheet_url(
                "https://docs.google.com/spreadsheets/d/e/published_123/pubhtml"
            )

    def test_google_api_worksheet_metadata_and_values_are_parsed(self) -> None:
        requested = []

        class FakeResponse:
            status_code = 200
            content = b'{"values":[["Name","Campus"],["Ada","North"]]}'

            def __init__(self, payload):
                self.payload = payload

            def json(self):
                return self.payload

        class FakeClient:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def get(self, url, **kwargs):
                requested.append((url, kwargs))
                if "/values/" in url:
                    return FakeResponse(
                        {"values": [["Name", "Campus"], ["Ada", "North"]]}
                    )
                return FakeResponse(
                    {
                        "spreadsheetId": "sheet_123",
                        "properties": {"title": "Registrations"},
                        "sheets": [
                            {"properties": {"sheetId": 42, "title": "Visitors"}}
                        ],
                    }
                )

        async def fetch():
            tabs = await fetch_google_sheet_tabs("sheet_123", "access-token")
            sheet_hash, frame = await fetch_google_sheet_api_dataset(
                "sheet_123", "Visitors", "access-token"
            )
            return tabs, sheet_hash, frame

        with patch.object(service.httpx, "AsyncClient", FakeClient):
            tabs, sheet_hash, frame = asyncio.run(fetch())

        self.assertEqual(tabs["title"], "Registrations")
        self.assertEqual(tabs["sheets"], [{"sheet_id": "42", "title": "Visitors"}])
        self.assertEqual(
            frame.to_dict(orient="records"),
            [{"Name": "Ada", "Campus": "North"}],
        )
        self.assertEqual(len(sheet_hash), 64)
        self.assertIn("Authorization", requested[0][1]["headers"])
        self.assertIn("values/", requested[1][0])

    def test_fetch_google_sheet_parses_public_csv(self) -> None:
        requested_urls = []

        class FakeResponse:
            status_code = 200
            headers = {"content-type": "text/csv"}
            content = b"Name,Campus\nAda,North\n"
            url = httpx.URL("https://docs.google.com/export.csv")

        class FakeClient:
            def __init__(self, **_kwargs) -> None:
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def get(self, url):
                requested_urls.append(url)
                return FakeResponse()

        async def fetch() -> tuple:
            return await fetch_google_sheet(
                "https://docs.google.com/spreadsheets/d/sheet_123/edit?gid=42"
            )

        with patch.object(service.httpx, "AsyncClient", FakeClient):
            sheet_id, gid, published, sheet_hash, frame = asyncio.run(fetch())

        self.assertIn("/d/sheet_123/export?format=csv&gid=42", requested_urls[0])
        self.assertEqual((sheet_id, gid, published), ("sheet_123", "42", False))
        self.assertEqual(frame.to_dict(orient="records"), [{"Name": "Ada", "Campus": "North"}])
        self.assertEqual(len(sheet_hash), 64)

    def test_fetch_zoho_form_paginates_and_maps_display_names(self) -> None:
        requested_pages = []

        class FakeResponse:
            status_code = 200

            def __init__(self, payload):
                self.payload = payload

            def json(self):
                return self.payload

        class FakeClient:
            def __init__(self, **_kwargs) -> None:
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def get(self, url, **kwargs):
                if url.endswith("/forms/123"):
                    return FakeResponse(
                        {
                            "status": "success",
                            "data": {
                                "form": {
                                    "api_name": "EventRegistration",
                                    "display_name": "Event Registration",
                                    "system_fields": [
                                        {
                                            "api_name": "ADDED_TIME",
                                            "display_name": "Added Time",
                                        }
                                    ],
                                    "pages": [
                                        {
                                            "fields": [
                                                {
                                                    "api_name": "FullName",
                                                    "display_name": "Full Name",
                                                },
                                                {
                                                    "api_name": "Campus",
                                                    "display_name": "Campus",
                                                },
                                            ]
                                        }
                                    ],
                                }
                            },
                        }
                    )

                page = kwargs["params"]["page"]
                requested_pages.append(page)
                if page == 1:
                    records = [
                        {
                            "id": "record-1",
                            "ADDED_TIME": "2026-11-30T09:00:00Z",
                            "FullName": {
                                "Name_First": "Ada",
                                "Name_Last": "Lovelace",
                            },
                            "Campus": "North",
                        }
                    ]
                    has_more = True
                else:
                    records = [
                        {
                            "id": "record-2",
                            "ADDED_TIME": "2026-11-30T10:00:00Z",
                            "FullName": {
                                "Name_First": "Grace",
                                "Name_Last": "Hopper",
                            },
                            "Campus": "South",
                        }
                    ]
                    has_more = False
                return FakeResponse(
                    {
                        "status": "success",
                        "data": {
                            "records": records,
                            "info": {"has_more": has_more},
                        },
                    }
                )

        async def fetch():
            return await fetch_zoho_form_dataset(
                "123", "access-token", "https://www.zohoapis.in"
            )

        with patch.object(service.httpx, "AsyncClient", FakeClient):
            form, frame = asyncio.run(fetch())

        self.assertEqual(requested_pages, [1, 2])
        self.assertEqual(form["display_name"], "Event Registration")
        self.assertEqual(
            frame.to_dict(orient="records"),
            [
                {
                    "Record ID": "record-1",
                    "Added Time": "2026-11-30T09:00:00Z",
                    "Full Name": "Ada, Lovelace",
                    "Campus": "North",
                },
                {
                    "Record ID": "record-2",
                    "Added Time": "2026-11-30T10:00:00Z",
                    "Full Name": "Grace, Hopper",
                    "Campus": "South",
                },
            ],
        )

    def test_comma_variants_of_a_name_count_as_one_visitor(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Doe, Jane", "Doe Jane"],
                    "Day of Visiting": ["Day 1 8th Oct", "Day 1 8th Oct"],
                }
            )
        )

        summary = build_registration_summary(frame)

        self.assertEqual(summary["all_days_unique_visitors"], 1)
        self.assertEqual(summary["daily_visitors"][0]["unique_visitors"], 1)

    def test_get_dataset_normalizes_names_from_existing_rows(self) -> None:
        dataset_id = uuid.uuid4()
        stored_row = {"Name": "Doe, Jane", "Campus": "North"}
        dataset_record = {
            "id": dataset_id,
            "name": "registrations.csv",
            "source": "Spreadsheet file",
            "columns_json": ["Name", "Campus"],
            "record_count": 1,
            "created_at": pd.Timestamp("2026-01-01T00:00:00Z").to_pydatetime(),
        }

        class FakeResult:
            def __init__(self, *, one=None, rows=None) -> None:
                self.one = one
                self.rows = rows or []

            def fetchone(self):
                return self.one

            def fetchall(self):
                return self.rows

        class FakeConnection:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, _params):
                if "FROM datasets" in query:
                    return FakeResult(one=dataset_record)
                return FakeResult(rows=[{"row_data": stored_row}])

        with patch.object(service, "connect", return_value=FakeConnection()):
            _, frame = service.get_dataset(dataset_id)

        self.assertEqual(frame.loc[0, "Name"], "Doe Jane")
        self.assertEqual(stored_row["Name"], "Doe, Jane")

    def test_selected_identity_columns_drive_duplicate_counts(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Email": ["a@example.com", "a@example.com", "b@example.com"],
                    "Amount": ["2", "3", "4"],
                }
            )
        )

        result = build_analytics(
            frame,
            AnalysisRequest(
                group_by="Email",
                duplicate_columns=["Email"],
                search="a@example.com",
            ),
        )

        self.assertEqual(result["filtered_records"], 2)
        self.assertEqual(result["unique_count"], 1)
        self.assertEqual(result["duplicate_count"], 1)
        self.assertEqual(result["group_counts"], [{"label": "a@example.com", "count": 2}])
        self.assertEqual(result["numeric_summary"][0]["sum"], 5.0)

    def test_multiple_field_filters_are_applied_together(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Campus": ["North", "North", "South"],
                    "Designation": ["Teacher", "Director", "Teacher"],
                }
            )
        )

        result = build_analytics(
            frame,
            AnalysisRequest(
                group_by="Designation",
                filters={"Campus": "North", "Designation": "Teacher"},
            ),
        )

        self.assertEqual(result["filtered_records"], 1)
        self.assertEqual(result["group_counts"], [{"label": "Teacher", "count": 1}])

    def test_create_event_trims_title_and_returns_event_details(self) -> None:
        event_id = uuid.uuid4()

        class FakeResult:
            def fetchone(self):
                return {
                    "id": event_id,
                    "title": "Open Day",
                    "event_date": pd.Timestamp("2026-11-30").date(),
                    "location": "North Campus",
                    "description": "Registration event",
                    "google_sheet_url": None,
                    "google_sheet_id": None,
                    "google_sheet_gid": None,
                    "google_sheet_published": False,
                    "google_sheet_hash": None,
                    "dataset_id": None,
                    "last_synced_at": None,
                    "last_sync_error": None,
                    "created_at": pd.Timestamp("2026-11-30T09:00:00Z").to_pydatetime(),
                }

        class FakeConnection:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params):
                self.query = query
                self.params = params
                return FakeResult()

        fake_connection = FakeConnection()

        async def post_event() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.post(
                    "/api/events",
                    json={
                        "title": "  Open Day  ",
                        "event_date": "2026-11-30",
                        "location": "North Campus",
                        "description": "Registration event",
                    },
                )

        with patch.object(service, "connect", return_value=fake_connection):
            response = asyncio.run(post_event())

        self.assertEqual(response.status_code, 201)
        self.assertEqual(fake_connection.params[1], "Open Day")
        self.assertEqual(response.json()["id"], str(event_id))
        self.assertEqual(response.json()["dataset_id"], None)

    def test_zoho_authorization_redirect_requests_offline_read_scopes(self) -> None:
        event_id = uuid.uuid4()

        class FakeConnection:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params=()):
                self.calls.append((query, params))
                return None

        fake_connection = FakeConnection()
        with (
            patch.object(service, "zoho_configuration_error", return_value=None),
            patch.object(service, "get_event", return_value={}),
            patch.object(service, "connect", return_value=fake_connection),
            patch.dict(
                "os.environ",
                {"ZOHO_CLIENT_ID": "client-id", "ZOHO_CLIENT_SECRET": "secret"},
            ),
        ):
            response = service.authorize_zoho(event_id)

        url = httpx.URL(response.headers["location"])
        self.assertEqual(response.status_code, 302)
        self.assertEqual(url.host, "accounts.zoho.in")
        self.assertEqual(
            url.params["scope"],
            "ZohoForms.api.forms.READ,ZohoForms.api.records.READ",
        )
        self.assertEqual(url.params["access_type"], "offline")
        self.assertEqual(url.params["prompt"], "consent")
        self.assertEqual(fake_connection.calls[1][1][0], url.params["state"])
        self.assertEqual(fake_connection.calls[1][1][1], event_id)

    def test_google_authorization_redirect_requests_offline_sheets_read_scope(self) -> None:
        event_id = uuid.uuid4()

        class FakeConnection:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params=()):
                self.calls.append((query, params))
                return None

        fake_connection = FakeConnection()
        with (
            patch.object(service, "google_configuration_error", return_value=None),
            patch.object(service, "get_event", return_value={}),
            patch.object(service, "connect", return_value=fake_connection),
            patch.dict(
                "os.environ",
                {"GOOGLE_CLIENT_ID": "client-id", "GOOGLE_CLIENT_SECRET": "secret"},
            ),
        ):
            response = service.authorize_google(event_id)

        url = httpx.URL(response.headers["location"])
        self.assertEqual(response.status_code, 302)
        self.assertEqual(url.host, "accounts.google.com")
        self.assertEqual(
            url.params["scope"],
            "https://www.googleapis.com/auth/spreadsheets.readonly",
        )
        self.assertEqual(url.params["access_type"], "offline")
        self.assertEqual(url.params["prompt"], "consent")
        self.assertEqual(fake_connection.calls[1][1][0], url.params["state"])
        self.assertEqual(fake_connection.calls[1][1][1], event_id)

    def test_google_oauth_callback_encrypts_tokens_before_persisting(self) -> None:
        event_id = uuid.uuid4()
        encryption_key = service.Fernet.generate_key()

        class FakeResult:
            def fetchone(self):
                return {"event_id": event_id}

        class FakeConnection:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params=()):
                self.calls.append((query, params))
                return FakeResult()

        class FakeResponse:
            status_code = 200

            def json(self):
                return {
                    "access_token": "access-secret",
                    "refresh_token": "refresh-secret",
                    "expires_in": 3600,
                }

        class FakeClient:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def post(self, _url, **_kwargs):
                return FakeResponse()

        fake_connection = FakeConnection()

        async def callback():
            return await service.google_oauth_callback(code="oauth-code", state="state")

        with (
            patch.object(service, "google_is_configured", return_value=True),
            patch.object(
                service,
                "_google_fernet",
                return_value=service.Fernet(encryption_key),
            ),
            patch.object(service, "connect", return_value=fake_connection),
            patch.object(service.httpx, "AsyncClient", FakeClient),
        ):
            response = asyncio.run(callback())

        insert = next(
            params
            for query, params in fake_connection.calls
            if "INSERT INTO google_connections" in query
        )
        cipher = service.Fernet(encryption_key)
        self.assertEqual(response.status_code, 303)
        self.assertIn(f"/events/{event_id}?google=connected", response.headers["location"])
        self.assertEqual(cipher.decrypt(insert[0].encode()), b"refresh-secret")
        self.assertEqual(cipher.decrypt(insert[1].encode()), b"access-secret")

    def test_zoho_oauth_callback_encrypts_tokens_before_persisting(self) -> None:
        event_id = uuid.uuid4()
        encryption_key = service.Fernet.generate_key()

        class FakeResult:
            def fetchone(self):
                return {"event_id": event_id}

        class FakeConnection:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params=()):
                self.calls.append((query, params))
                return FakeResult()

        class FakeResponse:
            status_code = 200

            def json(self):
                return {
                    "access_token": "access-secret",
                    "refresh_token": "refresh-secret",
                    "expires_in": 3600,
                    "api_domain": "https://www.zohoapis.in",
                }

        class FakeClient:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def post(self, _url, **_kwargs):
                return FakeResponse()

        fake_connection = FakeConnection()

        async def callback():
            return await service.zoho_oauth_callback(code="oauth-code", state="state")

        with (
            patch.object(service, "zoho_is_configured", return_value=True),
            patch.object(
                service,
                "_zoho_fernet",
                return_value=service.Fernet(encryption_key),
            ),
            patch.object(service, "_zoho_accounts_url", return_value="https://accounts.zoho.in"),
            patch.object(service, "connect", return_value=fake_connection),
            patch.object(service.httpx, "AsyncClient", FakeClient),
        ):
            response = asyncio.run(callback())

        insert = next(
            params
            for query, params in fake_connection.calls
            if "INSERT INTO zoho_connections" in query
        )
        cipher = service.Fernet(encryption_key)
        self.assertEqual(response.status_code, 303)
        self.assertIn(f"/events/{event_id}?zoho=connected", response.headers["location"])
        self.assertEqual(cipher.decrypt(insert[2].encode()), b"refresh-secret")
        self.assertEqual(cipher.decrypt(insert[3].encode()), b"access-secret")

    def test_expired_zoho_access_token_is_refreshed_and_encrypted(self) -> None:
        encryption_key = service.Fernet.generate_key()
        cipher = service.Fernet(encryption_key)
        saved = {
            "data_center": "in",
            "api_domain": "https://www.zohoapis.in",
            "encrypted_refresh_token": cipher.encrypt(b"refresh-secret").decode(),
            "encrypted_access_token": cipher.encrypt(b"expired-token").decode(),
            "access_token_expires_at": (
                pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=5)
            ).to_pydatetime(),
        }
        refresh_requests = []

        class FakeResult:
            def fetchone(self):
                return saved

        class FakeConnection:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params=()):
                self.calls.append((query, params))
                return FakeResult()

        class FakeResponse:
            status_code = 200

            def json(self):
                return {
                    "access_token": "new-access-token",
                    "expires_in": 3600,
                    "api_domain": "https://www.zohoapis.in",
                }

        class FakeClient:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            async def post(self, url, data):
                refresh_requests.append((url, data))
                return FakeResponse()

        fake_connection = FakeConnection()

        async def refresh():
            return await service.get_zoho_access_token()

        with (
            patch.object(service, "zoho_configuration_error", return_value=None),
            patch.object(service, "_zoho_fernet", return_value=cipher),
            patch.object(service, "_zoho_accounts_url", return_value="https://accounts.zoho.in"),
            patch.object(service, "connect", return_value=fake_connection),
            patch.object(service.httpx, "AsyncClient", FakeClient),
        ):
            access_token, api_domain = asyncio.run(refresh())

        self.assertEqual(access_token, "new-access-token")
        self.assertEqual(api_domain, "https://www.zohoapis.in")
        self.assertEqual(refresh_requests[0][1]["refresh_token"], "refresh-secret")
        self.assertEqual(
            cipher.decrypt(fake_connection.calls[1][1][1].encode()),
            b"new-access-token",
        )

    def test_connecting_sheet_creates_dataset_and_updates_event(self) -> None:
        event_id = uuid.uuid4()
        dataset_id = uuid.uuid4()
        checked_at = pd.Timestamp("2026-11-30T09:00:00Z").to_pydatetime()
        event = {
            "id": event_id,
            "title": "Open Day",
            "event_date": None,
            "location": "",
            "description": "",
            "google_sheet_url": None,
            "google_sheet_id": None,
            "google_sheet_gid": None,
            "google_sheet_published": False,
            "google_sheet_hash": None,
            "dataset_id": None,
            "last_synced_at": None,
            "last_sync_error": None,
            "created_at": checked_at,
        }
        updated_event = {
            **event,
            "google_sheet_url": (
                "https://docs.google.com/spreadsheets/d/sheet_123/edit"
            ),
            "google_sheet_id": "sheet_123",
            "google_sheet_gid": "0",
            "google_sheet_hash": "sheet-hash",
            "dataset_id": dataset_id,
            "last_synced_at": checked_at,
        }
        frame = pd.DataFrame({"Name": ["Ada"], "Campus": ["North"]})

        class FakeConnection:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, _query, _params):
                return None

        async def fake_fetch(_url):
            return "sheet_123", "0", False, "sheet-hash", frame

        with (
            patch.object(service, "get_event", side_effect=[event, updated_event]),
            patch.object(service, "fetch_google_sheet", side_effect=fake_fetch),
            patch.object(
                service,
                "persist_dataset",
                return_value={"id": str(dataset_id)},
            ) as persist,
            patch.object(service, "connect", return_value=FakeConnection()),
        ):
            result = asyncio.run(
                sync_event_sheet(
                    event_id,
                    "https://docs.google.com/spreadsheets/d/sheet_123/edit",
                )
            )

        persist.assert_called_once_with("Open Day", "Google Sheet", frame)
        self.assertTrue(result["data_changed"])
        self.assertEqual(result["event"]["dataset_id"], str(dataset_id))

    def test_connecting_google_api_worksheet_persists_private_sheet_records(self) -> None:
        event_id = uuid.uuid4()
        dataset_id = uuid.uuid4()
        checked_at = pd.Timestamp("2026-11-30T09:00:00Z").to_pydatetime()
        event = {
            "id": event_id,
            "title": "Open Day",
            "event_date": None,
            "location": "",
            "description": "",
            "google_sheet_url": None,
            "google_sheet_id": None,
            "google_sheet_gid": None,
            "google_sheet_tab_name": None,
            "google_sheet_auth": False,
            "google_sheet_hash": None,
            "zoho_form_id": None,
            "dataset_id": None,
            "last_synced_at": None,
            "last_sync_error": None,
            "created_at": checked_at,
        }
        updated_event = {
            **event,
            "google_sheet_url": "https://docs.google.com/spreadsheets/d/sheet_123/edit",
            "google_sheet_id": "sheet_123",
            "google_sheet_gid": "42",
            "google_sheet_tab_name": "Visitors",
            "google_sheet_auth": True,
            "google_sheet_hash": "sheet-hash",
            "dataset_id": dataset_id,
            "last_synced_at": checked_at,
        }
        frame = pd.DataFrame({"Name": ["Ada"], "Campus": ["North"]})

        class FakeConnection:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, _query, _params):
                return None

        async def fake_token():
            return "access-token"

        async def fake_tabs(_spreadsheet_id, _access_token):
            return {
                "spreadsheet_id": "sheet_123",
                "title": "Registrations",
                "sheets": [{"sheet_id": "42", "title": "Visitors"}],
            }

        async def fake_fetch(_spreadsheet_id, _sheet_title, _access_token):
            return "sheet-hash", frame

        with (
            patch.object(service, "get_event", side_effect=[event, updated_event]),
            patch.object(service, "get_google_access_token", side_effect=fake_token),
            patch.object(service, "fetch_google_sheet_tabs", side_effect=fake_tabs),
            patch.object(
                service, "fetch_google_sheet_api_dataset", side_effect=fake_fetch
            ),
            patch.object(
                service,
                "persist_dataset",
                return_value={"id": str(dataset_id)},
            ) as persist,
            patch.object(service, "connect", return_value=FakeConnection()),
        ):
            result = asyncio.run(
                sync_google_sheets_api_event(
                    event_id,
                    "https://docs.google.com/spreadsheets/d/sheet_123/edit",
                    "42",
                )
            )

        persist.assert_called_once()
        self.assertEqual(persist.call_args.args[:2], ("Open Day", "Google Sheets API"))
        self.assertEqual(
            dataframe_records(persist.call_args.args[2]),
            dataframe_records(frame),
        )
        self.assertTrue(result["data_changed"])
        self.assertEqual(result["event"]["source_type"], "google_sheet")
        self.assertEqual(result["event"]["google_sheet_tab_name"], "Visitors")
        self.assertTrue(result["event"]["google_sheet_auth"])

    def test_connecting_zoho_form_persists_records_for_event(self) -> None:
        event_id = uuid.uuid4()
        dataset_id = uuid.uuid4()
        checked_at = pd.Timestamp("2026-11-30T09:00:00Z").to_pydatetime()
        event = {
            "id": event_id,
            "title": "Open Day",
            "event_date": None,
            "location": "",
            "description": "",
            "google_sheet_url": None,
            "zoho_form_id": None,
            "zoho_form_hash": None,
            "dataset_id": None,
            "last_synced_at": None,
            "last_sync_error": None,
            "created_at": checked_at,
        }
        updated_event = {
            **event,
            "zoho_form_id": "123",
            "zoho_form_api_name": "EventRegistration",
            "zoho_form_name": "Event Registration",
            "dataset_id": dataset_id,
            "last_synced_at": checked_at,
        }
        frame = pd.DataFrame({"Full Name": ["Ada Lovelace"], "Campus": ["North"]})

        class FakeConnection:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, _params):
                self.query = query
                return None

        async def fake_token():
            return "access-token", "https://www.zohoapis.in"

        async def fake_fetch(_form_id, _access_token, _api_domain):
            return {
                "id": "123",
                "api_name": "EventRegistration",
                "display_name": "Event Registration",
            }, frame

        with (
            patch.object(service, "get_event", side_effect=[event, updated_event]),
            patch.object(service, "get_zoho_access_token", side_effect=fake_token),
            patch.object(service, "fetch_zoho_form_dataset", side_effect=fake_fetch),
            patch.object(
                service,
                "persist_dataset",
                return_value={"id": str(dataset_id)},
            ) as persist,
            patch.object(service, "connect", return_value=FakeConnection()),
        ):
            result = asyncio.run(sync_zoho_event(event_id, "123"))

        persist.assert_called_once()
        self.assertEqual(persist.call_args.args[:2], ("Open Day", "Zoho Forms"))
        self.assertEqual(
            dataframe_records(persist.call_args.args[2]),
            dataframe_records(frame),
        )
        self.assertTrue(result["data_changed"])
        self.assertEqual(result["event"]["source_type"], "zoho")
        self.assertEqual(result["event"]["zoho_form_name"], "Event Registration")
        self.assertEqual(result["event"]["dataset_id"], str(dataset_id))

    def test_switching_event_from_sheet_to_zoho_replaces_its_source(self) -> None:
        event_id = uuid.uuid4()
        dataset_id = uuid.uuid4()
        checked_at = pd.Timestamp.now(tz="UTC").to_pydatetime()
        event = {
            "id": event_id,
            "title": "Open Day",
            "event_date": None,
            "location": "",
            "description": "",
            "google_sheet_url": "https://docs.google.com/spreadsheets/d/sheet_123/edit",
            "google_sheet_id": "sheet_123",
            "google_sheet_gid": "0",
            "google_sheet_published": False,
            "google_sheet_hash": "sheet-hash",
            "zoho_form_id": None,
            "zoho_form_hash": None,
            "dataset_id": dataset_id,
            "last_synced_at": checked_at,
            "last_sync_error": None,
            "created_at": checked_at,
        }
        updated_event = {
            **event,
            "google_sheet_url": None,
            "zoho_form_id": "123",
            "zoho_form_api_name": "EventRegistration",
            "zoho_form_name": "Event Registration",
            "zoho_form_hash": "form-hash",
        }
        frame = pd.DataFrame({"Full Name": ["Ada Lovelace"], "Campus": ["North"]})

        class FakeConnection:
            def __init__(self):
                self.queries = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, _params):
                self.queries.append(query)
                return None

        fake_connection = FakeConnection()

        async def fake_token():
            return "access-token", "https://www.zohoapis.in"

        async def fake_fetch(_form_id, _access_token, _api_domain):
            return {
                "id": "123",
                "api_name": "EventRegistration",
                "display_name": "Event Registration",
            }, frame

        with (
            patch.object(service, "get_event", side_effect=[event, updated_event]),
            patch.object(service, "get_zoho_access_token", side_effect=fake_token),
            patch.object(service, "fetch_zoho_form_dataset", side_effect=fake_fetch),
            patch.object(service, "replace_dataset_rows") as replace,
            patch.object(service, "connect", return_value=fake_connection),
        ):
            result = asyncio.run(sync_zoho_event(event_id, "123"))

        replace.assert_called_once()
        self.assertEqual(replace.call_args.args[:2], (dataset_id, "Open Day"))
        self.assertEqual(replace.call_args.kwargs["source"], "Zoho Forms")
        self.assertTrue(
            any(
                "DELETE FROM designation_aliases" in query
                for query in fake_connection.queries
            )
        )
        self.assertTrue(
            any("google_sheet_url = NULL" in query for query in fake_connection.queries)
        )
        self.assertTrue(result["data_changed"])
        self.assertEqual(result["event"]["source_type"], "zoho")

    def test_unknown_column_is_rejected(self) -> None:
        frame = pd.DataFrame({"Name": ["Ada"]})

        with self.assertRaisesRegex(ValueError, "Unknown grouping column"):
            build_analytics(frame, AnalysisRequest(group_by="Missing"))

    def test_missing_identity_values_are_not_counted_as_duplicates(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame({"Email": ["a@example.com", "a@example.com", None]})
        )

        result = build_analytics(
            frame, AnalysisRequest(duplicate_columns=["Email"])
        )

        self.assertEqual(result["unique_count"], 2)
        self.assertEqual(result["duplicate_count"], 1)

    def test_registration_summary_counts_unique_visitors_across_multiple_days(
        self,
    ) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Ada", "ada", "Grace", " ", "Ada", None],
                    "Day of Visiting": [
                        "Day 1 8th Oct",
                        "Day 1 8th Oct, Day 2 9th Oct",
                        "Day 3 10th Oct",
                        "Day 1 8th Oct",
                        "Day 1 8th Oct",
                        None,
                    ],
                }
            )
        )

        summary = build_registration_summary(frame)

        self.assertEqual(summary["total_registrations"], 6)
        self.assertEqual(summary["all_days_unique_visitors"], 2)
        self.assertEqual(
            summary["daily_visitors"],
            [
                {"day": "Day 1", "unique_visitors": 1},
                {"day": "Day 2", "unique_visitors": 1},
                {"day": "Day 3", "unique_visitors": 1},
            ],
        )

    def test_registration_summary_without_matching_columns_is_unavailable(
        self,
    ) -> None:
        summary = build_registration_summary(
            pd.DataFrame({"Email": ["a@example.com"], "Event date": ["Oct 8"]})
        )

        self.assertEqual(summary["total_registrations"], 1)
        self.assertIsNone(summary["all_days_unique_visitors"])
        self.assertTrue(
            all(day["unique_visitors"] is None for day in summary["daily_visitors"])
        )

    def test_registration_summary_endpoint_returns_counts(self) -> None:
        dataset_id = uuid.uuid4()
        dataset = {
            "id": str(dataset_id),
            "name": "registrations.csv",
            "source": "Spreadsheet file",
            "columns": ["Name", "Day of Visiting"],
            "record_count": 2,
        }
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Ada", "Ada"],
                    "Day of Visiting": [
                        "Day 1 8th Oct",
                        "Day 1 8th Oct, Day 2 9th Oct",
                    ],
                }
            )
        )

        async def get_summary() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.get(
                    f"/api/datasets/{dataset_id}/registration-summary"
                )

        with patch.object(service, "get_dataset", return_value=(dataset, frame)):
            response = asyncio.run(get_summary())

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["total_registrations"], 2)
        self.assertEqual(payload["all_days_unique_visitors"], 1)
        self.assertEqual(
            [day["unique_visitors"] for day in payload["daily_visitors"]],
            [1, 1, 0],
        )

    def test_attendance_report_compares_registered_and_visited_people(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Ada", "ada", "Grace", "Sam", None],
                    "Day of Visiting": [
                        "Day 1 8th Oct",
                        None,
                        None,
                        "Day 2 9th Oct",
                        "Day 3 10th Oct",
                    ],
                    "Designation": [
                        "Director",
                        "Director",
                        "Teacher",
                        "Teacher",
                        None,
                    ],
                }
            )
        )

        report = build_attendance_report(frame)

        self.assertTrue(report["available"])
        self.assertEqual(report["total_registrations"], 5)
        self.assertEqual(report["unique_registered_people"], 3)
        self.assertEqual(report["visited_people"], 2)
        self.assertEqual(report["not_visited_people"], 1)
        self.assertEqual(report["attendance_rate"], 66.7)
        self.assertEqual(
            [row["attendance_status"] for row in report["records"]],
            ["Visited", "Visited", "Not visited", "Visited", "Visited"],
        )
        self.assertEqual(report["records"][0]["Designation"], "Director")

    def test_attendance_endpoint_returns_report(self) -> None:
        dataset_id = uuid.uuid4()
        dataset = {"id": str(dataset_id)}
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Ada", "Grace"],
                    "Day of Visiting": ["Day 1 8th Oct", None],
                }
            )
        )

        async def get_attendance() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.get(f"/api/datasets/{dataset_id}/attendance")

        with patch.object(service, "get_dataset", return_value=(dataset, frame)):
            response = asyncio.run(get_attendance())

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["visited_people"], 1)
        self.assertEqual(payload["not_visited_people"], 1)
        self.assertEqual(payload["records"][1]["attendance_status"], "Not visited")

    def test_analytics_includes_filtered_day_and_category_visualizations(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {
                    "Name": ["Ada", "Ada", "Grace", "Sam"],
                    "Day of Visiting": [
                        "Day 1 8th Oct",
                        "Day 1 8th Oct, Day 2 9th Oct",
                        "Day 3 10th Oct",
                        "Day 2 9th Oct",
                    ],
                    "Designation": ["Director", "Director", "Teacher", "Teacher"],
                    "Campus": ["East", "East", "West", "West"],
                }
            )
        )

        result = build_analytics(frame, AnalysisRequest())

        self.assertEqual(
            result["visualizations"]["daily_visitors"],
            [
                {"label": "Day 1", "count": 1},
                {"label": "Day 2", "count": 2},
                {"label": "Day 3", "count": 1},
            ],
        )
        self.assertEqual(
            result["visualizations"]["designation_counts"],
            [{"label": "Director", "count": 2}, {"label": "Teacher", "count": 2}],
        )
        self.assertEqual(
            result["visualizations"]["campus_counts"],
            [{"label": "East", "count": 2}, {"label": "West", "count": 2}],
        )
        self.assertEqual(
            result["visualizations"]["name_counts"],
            [
                {"label": "Ada", "count": 2},
                {"label": "Grace", "count": 1},
                {"label": "Sam", "count": 1},
            ],
        )

        filtered = build_analytics(
            frame, AnalysisRequest(filter_column="Campus", filter_value="East")
        )
        self.assertEqual(
            filtered["visualizations"]["designation_counts"],
            [{"label": "Director", "count": 2}],
        )
        self.assertEqual(
            filtered["visualizations"]["daily_visitors"],
            [
                {"label": "Day 1", "count": 1},
                {"label": "Day 2", "count": 1},
                {"label": "Day 3", "count": 0},
            ],
        )

    def test_designation_merge_report_suggests_plural_variants(self) -> None:
        frame = clean_dataframe(
            pd.DataFrame(
                {"Designation": ["Teacher", "Teacher", "Teacher", "Teachers", "Teachers"]}
            )
        )

        report = build_designation_merge_report(frame, {})

        self.assertTrue(report["available"])
        self.assertEqual(report["similarity_threshold"], 90)
        self.assertEqual(
            report["suggestions"],
            [
                {
                    "source_value": "Teachers",
                    "suggested_value": "Teacher",
                    "similarity": 93.3,
                    "source_count": 2,
                    "suggested_count": 3,
                }
            ],
        )

    def test_designation_merge_chains_remain_undoable(self) -> None:
        first_merge = service._merged_designation_aliases(
            {}, "Teacher", "Teachers"
        )
        chained_merge = service._merged_designation_aliases(
            first_merge, "Teachers", "Educator"
        )
        after_undoing_second_merge = {
            source: canonical
            for source, canonical in chained_merge.items()
            if source != "Teachers"
        }

        self.assertEqual(chained_merge, {"Teacher": "Teachers", "Teachers": "Educator"})
        self.assertEqual(
            service._resolve_designation("Teacher", chained_merge), "Educator"
        )
        self.assertEqual(
            service._resolve_designation("Teacher", after_undoing_second_merge),
            "Teachers",
        )

    def test_designation_merge_endpoint_persists_mapping_without_editing_rows(
        self,
    ) -> None:
        dataset_id = uuid.uuid4()
        dataset = {"id": str(dataset_id)}
        frame = clean_dataframe(
            pd.DataFrame(
                {"Designation": ["Teacher", "Teachers"], "Name": ["Ada", "Grace"]}
            )
        )

        class FakeConnection:
            def __init__(self) -> None:
                self.queries = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params) -> None:
                self.queries.append((query, params))

        fake_connection = FakeConnection()

        async def post_merge() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.post(
                    f"/api/datasets/{dataset_id}/designation-merges",
                    json={
                        "source_value": "Teachers",
                        "canonical_value": "Teacher",
                    },
                )

        with (
            patch.object(service, "get_dataset", return_value=(dataset, frame)),
            patch.object(
                service,
                "get_designation_merges",
                side_effect=[{}, {"Teachers": "Teacher"}],
            ),
            patch.object(service, "connect", return_value=fake_connection),
        ):
            response = asyncio.run(post_merge())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["merges"][0]["canonical_value"], "Teacher")
        self.assertEqual(len(fake_connection.queries), 1)
        self.assertEqual(frame["Designation"].tolist(), ["Teacher", "Teachers"])

    def test_undo_designation_merge_removes_only_selected_alias(self) -> None:
        dataset_id = uuid.uuid4()
        dataset = {"id": str(dataset_id)}
        frame = clean_dataframe(
            pd.DataFrame(
                {"Designation": ["Teacher", "Teachers"], "Name": ["Ada", "Grace"]}
            )
        )

        class FakeConnection:
            def __init__(self) -> None:
                self.queries = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, params) -> None:
                self.queries.append((query, params))

        fake_connection = FakeConnection()

        async def undo_merge() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.post(
                    f"/api/datasets/{dataset_id}/designation-merges/undo",
                    json={"source_value": "Teachers"},
                )

        with (
            patch.object(service, "get_dataset", return_value=(dataset, frame)),
            patch.object(
                service,
                "get_designation_merges",
                side_effect=[{"Teachers": "Teacher"}, {}],
            ),
            patch.object(service, "connect", return_value=fake_connection),
        ):
            response = asyncio.run(undo_merge())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["merges"], [])
        self.assertEqual(len(fake_connection.queries), 1)
        self.assertEqual(frame["Designation"].tolist(), ["Teacher", "Teachers"])

    def test_analytics_endpoint_returns_dashboard_payload(self) -> None:
        dataset_id = uuid.uuid4()
        dataset = {
            "id": str(dataset_id),
            "name": "registrations.csv",
            "source": "Spreadsheet file",
            "columns_json": ["Email", "Amount"],
            "columns": ["Email", "Amount"],
            "record_count": 2,
            "created_at": "2026-01-01T00:00:00+00:00",
        }
        frame = clean_dataframe(
            pd.DataFrame(
                {"Email": ["a@example.com", "a@example.com"], "Amount": ["2", "3"]}
            )
        )

        async def post_analytics() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.post(
                    f"/api/datasets/{dataset_id}/analytics",
                    json={
                        "group_by": "Email",
                        "duplicate_columns": ["Email"],
                    },
                )

        with (
            patch.object(service, "get_dataset", return_value=(dataset, frame)),
            patch.object(service, "get_designation_merges", return_value={}),
        ):
            response = asyncio.run(post_analytics())

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["unique_count"], 1)
        self.assertEqual(payload["duplicate_count"], 1)
        self.assertEqual(payload["group_counts"], [{"label": "a@example.com", "count": 2}])

    def test_analytics_applies_designation_merge_to_analytics_view(self) -> None:
        dataset_id = uuid.uuid4()
        dataset = {
            "id": str(dataset_id),
            "name": "registrations.csv",
            "source": "Spreadsheet file",
            "columns_json": ["Name", "Designation"],
            "columns": ["Name", "Designation"],
            "record_count": 2,
            "created_at": "2026-01-01T00:00:00+00:00",
        }
        frame = clean_dataframe(
            pd.DataFrame(
                {"Name": ["Ada", "Grace"], "Designation": ["Teacher", "Teachers"]}
            )
        )

        async def post_analytics() -> httpx.Response:
            transport = httpx.ASGITransport(app=service.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://test"
            ) as client:
                return await client.post(
                    f"/api/datasets/{dataset_id}/analytics",
                    json={
                        "group_by": "Designation",
                        "filter_column": "Designation",
                        "filter_value": "Teachers",
                    },
                )

        with (
            patch.object(service, "get_dataset", return_value=(dataset, frame)),
            patch.object(
                service,
                "get_designation_merges",
                return_value={"Teachers": "Teacher"},
            ),
        ):
            response = asyncio.run(post_analytics())

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["group_counts"], [{"label": "Teacher", "count": 2}])
        self.assertEqual(
            payload["visualizations"]["designation_counts"],
            [{"label": "Teacher", "count": 2}],
        )
        self.assertEqual(
            [row["Designation"] for row in payload["records"]],
            ["Teacher", "Teacher"],
        )
        self.assertEqual(frame["Designation"].tolist(), ["Teacher", "Teachers"])

    def test_persist_dataset_bulk_inserts_rows_with_a_cursor(self) -> None:
        class FakeCursor:
            def __init__(self) -> None:
                self.executed_rows = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def executemany(self, _query, rows) -> None:
                self.executed_rows.extend(rows)

        class FakeConnection:
            def __init__(self) -> None:
                self.cursor_instance = FakeCursor()
                self.executed_queries = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, query, _params) -> None:
                self.executed_queries.append(query)

            def cursor(self):
                return self.cursor_instance

        fake_connection = FakeConnection()
        frame = pd.DataFrame({"Name": ["Ada", "Grace"]})

        with patch.object(service, "connect", return_value=fake_connection):
            dataset = service.persist_dataset("test.csv", "test", frame)

        self.assertEqual(dataset["record_count"], 2)
        self.assertEqual(len(fake_connection.cursor_instance.executed_rows), 2)
        self.assertTrue(
            all(
                isinstance(row[2], Jsonb)
                for row in fake_connection.cursor_instance.executed_rows
            )
        )


if __name__ == "__main__":
    unittest.main()
