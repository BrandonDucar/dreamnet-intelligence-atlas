# Security

DreamNet Atlas is an open-source intelligence research interface. It is not an
operational military system, emergency alerting service, investment adviser, or
authoritative source of truth.

## Boundaries

- Public feeds are treated as untrusted source reports.
- AI output is never promoted to observed fact.
- Browser clients never receive the Gemini API key.
- The production API key must be stored with `wrangler secret put GEMINI_API_KEY`.
- Claims retain source references, timestamps, classifications, and hashes.
- No endpoint may scan arbitrary hosts, execute downloaded code, or accept
  credentials in request bodies.

Please report vulnerabilities through GitHub private vulnerability reporting.
Do not include live credentials, personal data, or exploit payloads in issues.

