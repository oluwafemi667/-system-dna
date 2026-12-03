# SYSTEM DNA: product rules

SYSTEM DNA analyzes a TypeScript or JavaScript repository and builds an evidence-backed graph of files, functions, classes, types, routes and data tables.

Non-negotiable rules for any change:
- Every node and relation carries evidence (file, line range, rule, analyzer version) and a tier: resolved, inferred or unresolved.
- Unresolved relations stay in the graph with the reason. Never hide them and never guess a target.
- No fake data, placeholder functionality, fabricated relationships or unsupported AI claims. Sample data is always labelled as sample.
- The analyzer never executes code from an analyzed repository.
- Do not weaken tests, lower accuracy targets (95% precision and recall) or bypass security gates.
- Untrusted repositories must not be processed until the Fly isolation gate has been run and passed.
- The assistant may answer only from stored evidence, and an answer is discarded unless it cites evidence it was given.
- UI: no emojis, professional icons only, no decorative elements without purpose.
