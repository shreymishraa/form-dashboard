# Form Dashboard

The project is organized as a React frontend and a Python analytics API backed by PostgreSQL:
## Live Deployment
- Frontend: https://form-dashboard-3.onrender.com
- Backend API: https://form-dashboard-2.onrender.com

- `frontend/` — React and Vite dashboard.
- `backend/` — FastAPI service using pandas and NumPy for analytics.
- `backend/legacy-express/` — preserved legacy Express app; not used by the current frontend.
- `database/` — Docker Compose configuration for PostgreSQL.
- PostgreSQL — stores imported datasets and cleaned records.

## Run locally

From the project root, start PostgreSQL in Docker:

```bash
docker compose -f database/compose.yaml up -d db
```

On the first run, prepare the Python environment:

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
cp -n .env.example .env
```

From the project root, start FastAPI:

```bash
cd backend
.venv/bin/python -m uvicorn app:app --reload --env-file .env --port 8000
```

In another terminal, start the frontend:

```bash
cd frontend
npm install
npm run dev
```

The frontend runs on `http://localhost:5173` and proxies `/api` requests to FastAPI on `http://localhost:8000`. Check `http://localhost:8000/api/health` for API and database status. Set `DATABASE_URL` and `CLIENT_ORIGIN` in `backend/.env` to override the local defaults.

The Dashboard accepts CSV/XLSX registration exports and public Zoho Forms report links hosted on `forms.zohopublic.com`. Imports are cleaned with pandas and persisted in PostgreSQL. File uploads are limited to 10 MB and 25,000 rows per worksheet; Zoho imports are limited to 10,000 records. A report link only exposes fields included in that public report.

## Event dashboards

Open **Events** to create an event before connecting its data. Enter the event name and optional date, location, and notes, then open the event and choose a source. New Google Sheets connections use the Google Sheets API with account authorization, so the spreadsheet can remain private as long as the authorized Google account can read it. Existing events using the legacy public CSV connector continue to sync. While an event dashboard is open, it checks the source every 30 seconds.

Event dashboards show registration and data-quality counts, numeric summaries, and a chart grouped by any source field. Add multiple exact-match filters on any fields, search across all fields, click chart bars to drill down, and export filtered rows as CSV. **Export PDF** opens the browser print dialog; choose **Save as PDF**. The report includes the current filters and visible table page.

### Google Sheets API connection

In Google Cloud Console, create or select a project, enable the **Google Sheets API**, and configure the OAuth consent screen. For local testing, choose **External** and add your Google account as a test user. Create an OAuth client ID for a **Web application** and add this exact authorized redirect URI:

```text
http://localhost:8000/api/google/oauth/callback
```

Set the client ID and secret from that OAuth client in `backend/.env`, along with the redirect URI and a new Fernet key:

```env
GOOGLE_CLIENT_ID=your-client-id
GOOGLE_CLIENT_SECRET=your-client-secret
GOOGLE_REDIRECT_URI=http://localhost:8000/api/google/oauth/callback
GOOGLE_TOKEN_ENCRYPTION_KEY=your-generated-fernet-key
```

Generate the key locally after installing backend requirements:

```bash
cd backend
.venv/bin/python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

Keep the OAuth client secret and encryption key private; do not commit them. Restart the backend after updating `.env`. Open an event, choose **Google Sheets**, authorize the Google account, paste a spreadsheet URL, load worksheets, and select the worksheet to connect. The backend requests read-only spreadsheet access, encrypts OAuth tokens in PostgreSQL, and refreshes access tokens automatically. The sheet does not need to be published or shared publicly.

### Zoho Forms connection

Event dashboards can also connect directly to an authorized Zoho Forms account. Create a server-based OAuth client in the [Zoho API Console](https://api-console.zoho.com/) and add the callback URL below as an authorized redirect URI. Then set these values in `backend/.env` (the account shown in the current Zoho setup uses the India data center):

```env
ZOHO_DATA_CENTER=in
ZOHO_CLIENT_ID=your-client-id
ZOHO_CLIENT_SECRET=your-client-secret
ZOHO_REDIRECT_URI=http://localhost:8000/api/zoho/oauth/callback
ZOHO_TOKEN_ENCRYPTION_KEY=your-generated-fernet-key
```

Generate the encryption key after installing backend requirements:

```bash
cd backend
.venv/bin/python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

Keep the client secret and encryption key private; do not commit them. Restart the backend after updating `.env`. Open an event, choose **Zoho Forms**, authorize the account, then select the form. The authorized Zoho user must own the form. The backend stores OAuth tokens encrypted in PostgreSQL and checks for new submissions every 30 seconds while the event dashboard is open. Zoho event imports support up to 25,000 records. Zoho API authorization is separate from the public form embed and report import.

The existing CSV/XLSX and public Zoho report import workflow remains available under **Data imports**.

To open the Ed Leadership form from **All Forms**, paste its public Zoho form URL (a link containing `/form/` and `/formperma/`) and select **Connect Zoho form**. This embeds the public form in the app; it does not load submissions. Import responses from **Data imports** with a public report link, or use the event dashboard's authorized Zoho Forms connection. The embed URL is saved in this browser's local storage.

## Analytics

Open **Analytics** after selecting an imported dataset to view day-wise unique visitor, designation, campus, and top-name charts alongside a grouped-count chart, searchable/filterable records, duplicate and unique counts, missing-cell count, and numeric summaries. Charts reflect the current search and filters; clicking a designation, campus, or name bar filters the records. Click a designation in the Dashboard preview or Analytics table to filter all records for that designation. Grouping and filtering can use any source column. Select one or more identity columns to define duplicate records; without a selection, complete rows are compared. The table supports sorting, pagination, and filtered CSV export.

The Dashboard also shows total registrations and unique visitors for Days 1–3 and across all days when a dataset has a name column and a day-of-visiting column. A registration listing multiple days counts once for each selected day; unique counts use nonblank names, compared without case sensitivity.

The event attendance view treats listed Day of Visiting values as actual visits. Registration records count rows, while registered, visited, and not-visited people counts deduplicate nonblank names; visited plus not visited equals unique registered people. It shows each registration row with its attendance status and all source fields; a repeated name is considered visited if any of its rows lists an event day.

The Dashboard's designation cleanup uses RapidFuzz to suggest labels with at least 90% similarity. Review and confirm each suggestion, or choose labels for a manual merge. Merges are saved per dataset, affect Analytics grouping, filters, and charts, and refresh already-open Analytics views; they can be undone without changing imported rows or attendance details. After reviewing merges, load the merged-data preview to inspect Name, Designation, Campus, and Day of Visiting, then download a CSV containing all source columns with merged designation labels.

Text values are trimmed and blank cells normalized during import. Commas in recognized name fields are replaced with spaces; previously imported database rows are normalized for app views without rewriting their stored values. Names that differed only by a comma may therefore count as one visitor. Imports remain available in PostgreSQL after the browser is refreshed. Duplicate detection reports counts and does not delete records.

The frontend uses the Python API on port 8000 for data imports and analytics. The legacy Express app is preserved under `backend/legacy-express/`.
