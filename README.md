# DreamNet Atlas

DreamNet Atlas is a user-facing live world-intelligence workspace where every
event is attached to evidence, every derived claim is classified, and every
export can be verified.

It is not an Osiris fork. Osiris helped demonstrate the value of a visual OSINT
surface; Atlas is a clean-room DreamNet implementation focused on provenance,
claim manufacturing, portable context, and agent interoperability.

## What Exists In V0.1

- Live USGS earthquake and NASA EONET event ingestion.
- Full-screen MapLibre intelligence map.
- Source-linked event records with source and ingestion timestamps.
- Deterministic SHA-256 hashes for normalized events and claims.
- Watchlists and filters.
- Living Claim workspace with explicit claim classes.
- Gemini briefing boundary using `gemini-3.6-flash`.
- Deterministic briefing fallback when Gemini is not configured.
- Warper Keeper-compatible Trapper JSON export.
- Public, agent-readable JSON API.
- Guided user onboarding.

## Trust Model

Atlas distinguishes:

- `OBSERVED`: directly reported by an identified source.
- `DERIVED`: deterministically calculated from observed evidence.
- `ESTIMATED`: calculated using declared assumptions.
- `HYPOTHESIZED`: plausible but not established.
- `CONFIRMED`: independently validated.
- `MEASURED`: observed after an intervention.

An AI narrative is never itself evidence.

## Local Development

```bash
npm install
npm run dev
```

Set the production Gemini secret without placing it in source control:

```bash
npx wrangler secret put GEMINI_API_KEY
```

Google AI Ultra increases access to Gemini, Antigravity, Jules, Notebook,
Flow, and other Google workbench surfaces. Gemini API usage is still billed
and governed separately.

## API

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/health` | GET | Runtime and model posture |
| `/api/events` | GET | Normalized, evidence-linked world events |
| `/api/briefing` | POST | Grounded briefing with receipt |
| `/openapi.json` | GET | Agent-readable API contract |

## Planned DreamNet Connections

```text
Source adapters
  -> Kafka raw event topics
  -> Temporal normalization workflows
  -> receipts and provenance
  -> outside Claim Factory
  -> contradiction and staleness review
  -> Memory Grid / World Graph
  -> Atlas
```

The public repository contains the client, schemas, and safe gateway contract.
Proprietary DreamNet orchestration, customer memory, policy, and production
credentials remain outside this repository.

