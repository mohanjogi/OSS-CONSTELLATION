# OSS Constellation

A map of the open-source contributor network — developers, repositories, languages, and the
contributions and follow relationships that connect them — backed by **CognoDB** and explored
through a "star map" web app where every developer is a star and every collaboration is a line
between stars.

Live data is pulled from the real GitHub API, not synthetic fixtures.

---

## Why a graph database?

The interesting questions about an open-source ecosystem are all questions about *paths* and
*neighborhoods*, not questions about rows:

- **"How is developer A connected to developer B?"** — There's no fixed number of hops. It might
  be a direct collaboration, or it might run through two shared repos and a follow relationship.
  In SQL this is a recursive CTE with an unbounded depth and a manual cycle guard. In Cypher it's
  one `shortestPath()` pattern.
- **"What should I contribute to next, based on my network?"** — This is collaborative filtering:
  find people who share a repo with me, then find *their* other repos. That's a self-join of the
  contributions table against itself, with a `NOT EXISTS` to exclude what I'm already in. In
  Cypher it's a two-hop pattern that reads like the sentence above.
- **"Who bridges the Rust and Zig communities?"** — Developers who contribute to repos in both
  languages. In SQL: two joins from developer → contribution → repo → language, intersected. In
  Cypher: two `MATCH` clauses sharing a variable.

None of these queries are impossible in a relational schema — they're just increasingly awkward
as the traversal depth grows, and the awkwardness compounds every time the question changes
shape. A graph database earns its place here because the *schema already looks like the questions
we want to ask*: nodes for entities, typed relationships for the connections between them, and
traversals that read like the English description of the query.

---

## Data model

```
                         ┌───────────────┐
                         │   Language    │
                         │  name         │
                         └───────▲───────┘
                                 │ WRITTEN_IN
                                 │
   ┌───────────┐   OWNS    ┌─────┴──────┐
   │ Developer │──────────▶│ Repository │
   │ login     │           │ fullName   │
   │ name      │           │ description│
   │ followers │           │ stars      │
   │ bio       │           │ forks      │
   │ location  │           │ url        │
   └─────┬─────┘           └─────▲──────┘
         │                       │
         │  FOLLOWS              │ CONTRIBUTES_TO
         │  (dev → dev)          │ {commits}
         └───────────────────────┘
         (self-relationship on Developer, shown separately
          from CONTRIBUTES_TO above for clarity)
```

**Nodes**

| Label | Key properties |
|---|---|
| `Developer` | `login` (unique), `name`, `avatarUrl`, `followers`, `publicRepos`, `bio`, `location` |
| `Repository` | `fullName` (unique), `name`, `description`, `stars`, `forks`, `url`, `createdAt` |
| `Language` | `name` (unique) |

**Relationships**

| Type | Direction | Properties | Meaning |
|---|---|---|---|
| `OWNS` | `(Developer)→(Repository)` | — | The repo's owner account |
| `CONTRIBUTES_TO` | `(Developer)→(Repository)` | `commits` | Appears in the repo's contributor list |
| `WRITTEN_IN` | `(Repository)→(Language)` | — | The repo's primary language |
| `FOLLOWS` | `(Developer)→(Developer)` | — | GitHub "follow" relationship |

Uniqueness constraints on `Developer.login`, `Repository.fullName`, and `Language.name` keep the
seed script idempotent — re-running it merges rather than duplicates.

---

## Project structure

```
oss-constellation/
├── server/
│   ├── index.js          # Express app entrypoint, static file serving, error handling
│   ├── db.js              # CognoDB (Bolt) driver singleton + connection health check
│   ├── queries/index.js   # Every Cypher statement, parameterized, in one place
│   └── routes/graph.js    # REST endpoints wrapping the queries
├── scripts/
│   └── seed.js            # Pulls real data from the GitHub API, loads it via Cypher
├── client/
│   ├── index.html
│   ├── css/style.css      # "Star map" design system
│   └── js/app.js          # Search, d3 force-graph rendering, the three query cards
├── .env.example
└── package.json
```

---

## Setup

### 1. Create your CognoDB instance

1. Go to [console.cognodb.com/signup](https://console.cognodb.com/signup) and create a free
   account (no credit card required).
2. From the console, create a free **c0** instance in the region of your choice. It provisions in
   under a minute.
3. Copy the connection URI (`bolt+s://<instance-id>.databases.cognodb.cloud`) and the generated
   password for the `cognodb` user — **the password is shown exactly once.**

### 2. Configure the app

```bash
git clone <this-repo-url>
cd oss-constellation
cp .env.example .env
```

Edit `.env`:

```bash
COGNODB_URI=bolt+s://<instance-id>.databases.cognodb.cloud
COGNODB_USER=cognodb
COGNODB_PASSWORD=<your generated password>

# optional, raises the GitHub API rate limit for seeding from 60 to 5,000 req/hr
GITHUB_TOKEN=

SEED_LANGUAGES=Rust,Zig
SEED_REPOS_PER_LANGUAGE=8
SEED_CONTRIBUTORS_PER_REPO=12
```

### 3. Install, seed, run

```bash
npm install
npm run seed     # pulls real GitHub data into CognoDB — takes 1-3 minutes
npm start        # http://localhost:3000
```

The seed script is safe to re-run — it `MERGE`s on the unique keys, so it only adds new data.

### 4. Try a different slice of the ecosystem

Change `SEED_LANGUAGES` in `.env` to any two GitHub language names (e.g. `TypeScript,Go`) and
re-run `npm run seed` to explore a different pair of communities and their bridge developers.

---

## The three main queries, explained

All queries live in `server/queries/index.js`, are parameterized (no string concatenation), and
are called through the official Neo4j Bolt driver.

**1. Shortest collaboration path** (`SHORTEST_COLLABORATION_PATH`)
```cypher
MATCH (a:Developer {login: $fromLogin}), (b:Developer {login: $toLogin})
MATCH path = shortestPath((a)-[:CONTRIBUTES_TO|FOLLOWS*1..6]-(b))
RETURN nodes(path), relationships(path), length(path)
```
A variable-length, multi-relationship-type traversal capped at 6 hops. Two developers are
"reachable" from each other through any mix of shared-repo and follow edges.

**2. Network-based repo recommendations** (`RECOMMEND_REPOSITORIES`)
```cypher
MATCH (me:Developer {login: $login})-[:CONTRIBUTES_TO]->(shared:Repository)
      <-[:CONTRIBUTES_TO]-(peer:Developer)-[:CONTRIBUTES_TO]->(rec:Repository)
WHERE NOT (me)-[:CONTRIBUTES_TO]->(rec)
RETURN rec, count(DISTINCT peer) AS peerCount
ORDER BY peerCount DESC
```
A two-hop collaborative-filtering traversal: people who share a repo with you, and what else
*they* work on, excluding what you're already in.

**3. Cross-language bridge developers** (`BRIDGE_DEVELOPERS`)
```cypher
MATCH (d:Developer)-[:CONTRIBUTES_TO]->(:Repository)-[:WRITTEN_IN]->(langA:Language {name: $languageA})
MATCH (d)-[:CONTRIBUTES_TO]->(:Repository)-[:WRITTEN_IN]->(langB:Language {name: $languageB})
RETURN d
```
Two three-hop patterns sharing the same `d`, finding developers present in both language
communities.

---

## Engineering notes

- **Connection details** are read from `process.env` only (`server/db.js`); `.env` is git-ignored.
- **Error handling**: if CognoDB is unreachable, `/api/health` and every other endpoint return a
  clean `503` with an explanatory message instead of a stack trace (see the centralized error
  handler in `server/index.js` and the `DB_UNAVAILABLE` tagging in `server/db.js`). The frontend
  surfaces this directly in the graph panel rather than failing silently.
- **No build step**: the client is static HTML/CSS/JS served directly by Express, so any static
  host (or the same Express process) can serve it in production.

---

## Deploying the demo

Any Node host works (Render, Railway, Fly.io, a small VM, etc.) — set the same environment
variables from `.env` in the host's config and run `npm start`. The app is a single Express
process serving both the API and the static client, so there's nothing else to configure.

---

## Screenshots
<img width="1792" height="1120" alt="Screenshot 2026-08-14 at 6 07 37 PM" src="https://github.com/user-attachments/assets/0caedb3f-57a4-4039-83c0-5f7be1c8f923" />
<img width="1792" height="1120" alt="Screenshot 2026-08-14 at 6 20 37 PM" src="https://github.com/user-attachments/assets/f1895736-9904-4c2a-ad45-6c26d8719df1" />
<img width="1792" height="1120" alt="Screenshot 2026-08-14 at 6 20 48 PM" src="https://github.com/user-attachments/assets/c74aa797-5427-4f00-9af9-ea27046f8ba2" />
<img width="1792" height="1120" alt="Screenshot 2026-08-14 at 6 20 55 PM" src="https://github.com/user-attachments/assets/579927a5-783e-43c0-95ae-fa74583e6097" />
<img width="1792" height="1120" alt="Screenshot 2026-08-14 at 6 21 50 PM" src="https://github.com/user-attachments/assets/92225af0-9c6b-4024-ba0e-e61f7bd6b201" />
<img width="435" height="508" alt="Screenshot 2026-08-14 at 6 24 19 PM" src="https://github.com/user-attachments/assets/782494cd-6dee-40da-bd23-0cdeffcceca6" />
<img width="375" height="501" alt="Screenshot 2026-08-14 at 6 24 39 PM" src="https://github.com/user-attachments/assets/d6024737-46ec-438c-b907-a1fbe7068f70" />
<img width="302" height="195" alt="Screenshot 2026-08-14 at 6 25 37 PM" src="https://github.com/user-attachments/assets/1be6ea32-0d2e-4e32-afde-4c75b3123ad6" />
<img width="609" height="665" alt="Screenshot 2026-08-14 at 6 25 53 PM" src="https://github.com/user-attachments/assets/a1d93fe7-3d35-4d69-95a2-9bdc0f65c71d" />






_Add screenshots of the running app here after seeding your instance — the search flow, the
constellation graph, and each of the three query cards._
