# Devpost submission text (draft)

**Tagline:** See how a codebase really works, with the receipts.

**Inspiration.** Architecture diagrams lie because nobody can check them. SYSTEM DNA builds the map from the code and attaches the source lines that prove each connection.

**What it does.** Point it at a TypeScript repository and it produces a graph of files, functions, classes and routes. Each relation carries its evidence (file and lines) and a confidence tier: resolved, inferred or unresolved. Impact analysis answers "what breaks if I change this?" and reports the relations it could not follow, so you know the answer is a lower bound. An assistant explains code but only from stored evidence and must cite it.

**How we built it.** TypeScript compiler API in a restricted host that reads a copy of the repository and never runs it; sandboxed extraction with secret redaction; Postgres with forced row level security and worker functions with lease checks; Next.js 16 and React 19 front end with a custom design system; Gemini for the citation-validated assistant.

**Challenges.** Honesty is expensive: package types are missing without node_modules, so many calls are unresolved. We show them instead of guessing. Accuracy is scored against hand-derived ground truth with fixed 95% targets.

**Accomplishments.** The analysis of this repository (about 330 files, 1,300 graph nodes, 9,200 relations) runs in a couple of seconds and is browsable end to end with evidence.

**What's next.** Table and query detection for the Data workspace, installed-package type support, more languages, GitHub App ingestion of private repositories.

**Built with.** TypeScript, Next.js, React, Tailwind, PostgreSQL, Gemini API, Playwright, Vitest.

## Demo script (about 3 minutes)

1. Overview: provenance (repo at commit), completeness, tier inventory, "why relations are unresolved".
2. Explore: search `analyzeTree`, open it, source with the declaration highlighted.
3. Graph: used by and uses, with tiers; point at a dashed unresolved relation and read its reason.
4. API: a route, its handler, how many functions it reaches and how many calls could not be followed.
5. Impact: select `analyzeTree`, raise depth, read the "lower bound" note.
6. Inspector: Ask about this, show the answer with citations (requires the Gemini key), then click a citation.
