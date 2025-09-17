# CursorAuto Web App (API/Web/Worker)

This is an early scaffold for a future SaaS: API, Web UI and background worker.

## Quick Start (Docker Compose)

1. Copy the example env:
```
cp docker/.env.example docker/.env
```

2. Launch the stack:
```
docker compose up --build
```

3. Run the database migrations (one-time, from the repo root):
```
npm run -w apps/web-app/api migrate
```

4. Services:
- API: http://localhost:8081/health
- Web: http://localhost:8080/ (placeholder page)
- Postgres: localhost:5432 (app/app, db: cursorauto)
- Redis: localhost:6379

Notes:
- The `.env` values control service ports, JWT secrets and DB/Redis settings.
- The API exposes auth endpoints plus CRUD for sequences and runs (with logs) and basic Cursor agent proxy routes.
- The background worker consumes the run queue and currently sends follow-ups sequentially via the Cursor API (one per prompt).
- Further work: richer sequence options, UI dashboard, webhook ingestion and detailed run monitoring.
- When adding Cursor webhooks, set `CURSOR_WEBHOOK_SECRET` and verify signatures.
