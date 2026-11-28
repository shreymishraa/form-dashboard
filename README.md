# Form Dashboard

The project is organized as two independent applications:

- `frontend/` — React and Vite dashboard.
- `backend/` — Express API.

## Run locally

In separate terminals:

```bash
cd frontend
npm install
npm run dev
```

```bash
cd backend
npm install
npm run dev
```

The frontend runs on `http://localhost:5173` by default and proxies `/api` requests to the backend on `http://localhost:8787`. Confirm the API is available at `http://localhost:8787/api/health`.
