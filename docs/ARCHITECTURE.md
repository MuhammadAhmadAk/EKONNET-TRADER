# EKONNET TRADES & PAYMENTS PLATFORM — Architecture (`docs/ARCHITECTURE.md`)

```mermaid
flowchart LR
  User["User Browser / Mobile"] --> Proxy["Plesk Apache/Nginx + index.php"]
  Proxy --> Next["Next.js 14.2.35 (Port 3000, PM2)"]
  Next --> Mongo["MongoDB (ekonnet_trader_db, ekonnet_ledger, ekonnet_iam)"]
  Next --> Py["Python FastAPI Engine (Port 8000, PM2)"]
  Next --> Ext["External Market APIs (Binance P2P, Mempool, Open ER-API, Alpha Vantage)"]
```

## Core Boundaries
- **Frontend & API Layer:** Next.js 14.2.35 App Router (`src/app/**`, `src/components/**`).
- **Database:** MongoDB (`src/lib/mongodb.ts`, `src/lib/database/index.ts`).
- **Python Microservice:** FastAPI (`services/python-engine/main.py`) for KYC vision & AI ticket summarization; isolated so Next.js remains online if Python restarts.
- **Health Check:** `GET /api/health` (`src/app/api/health/route.ts`).
