# Repository structure

- apps/web: the web application (app router, shell, API routes, assistant).
- apps/extractor: sandboxed extractor with limits, redaction and no network.
- packages/*: analyzer, graph-model, ingest, store-read, db, secrets, collector, ui, authz.
- accuracy-lab: hand-written fixtures and ground-truth files that score the analyzer.
- infra/isolation: the Fly no-network isolation test.
- docs: threat model, deployment guide and Devpost material.
