/**
 * Seeds CognoDB with a real slice of the open-source contributor network,
 * pulled live from the GitHub REST API.
 *
 * For each configured language:
 *   1. Fetch the top starred repositories.
 *   2. For each repo: create (:Repository), link -[:WRITTEN_IN]->(:Language),
 *      link -[:OWNS]<-(:Developer) for the repo owner.
 *   3. Fetch top contributors for that repo, create (:Developer) nodes and
 *      -[:CONTRIBUTES_TO {commits}]-> relationships.
 *   4. For a sample of contributors, fetch who they follow to add
 *      -[:FOLLOWS]-> edges (this is what makes collaboration-path queries
 *      interesting — it connects people, not just repos).
 *
 * Everything is written with parameterized Cypher via the official Neo4j
 * driver — no string concatenation.
 */
require("dotenv").config();
const neo4j = require("neo4j-driver");

const GITHUB_API = "https://api.github.com";
const TOKEN = process.env.GITHUB_TOKEN;
const LANGUAGES = (process.env.SEED_LANGUAGES || "Rust,Zig").split(",").map((s) => s.trim());
const REPOS_PER_LANGUAGE = parseInt(process.env.SEED_REPOS_PER_LANGUAGE, 10) || 8;
const CONTRIBUTORS_PER_REPO = parseInt(process.env.SEED_CONTRIBUTORS_PER_REPO, 10) || 12;
const FOLLOW_SAMPLE_SIZE = 25; // how many developers we fetch "following" lists for

async function ghFetch(pathAndQuery) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "oss-constellation-seed" };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;

  const res = await fetch(`${GITHUB_API}${pathAndQuery}`, { headers });
  if (res.status === 403 || res.status === 429) {
    const resetAt = res.headers.get("x-ratelimit-reset");
    const waitMsg = resetAt ? ` Rate limit resets at ${new Date(resetAt * 1000).toISOString()}.` : "";
    throw new Error(
      `GitHub API rate-limited (${res.status}).${waitMsg} Set GITHUB_TOKEN in .env to raise the limit to 5,000/hr.`
    );
  }
  if (!res.ok) {
    throw new Error(`GitHub API error ${res.status} for ${pathAndQuery}: ${await res.text()}`);
  }
  return res.json();
}

async function fetchTopRepos(language, count) {
  const data = await ghFetch(
    `/search/repositories?q=${encodeURIComponent(`language:${language}`)}&sort=stars&order=desc&per_page=${count}`
  );
  return data.items || [];
}

async function fetchContributors(owner, repo, count) {
  try {
    return await ghFetch(`/repos/${owner}/${repo}/contributors?per_page=${count}&anon=false`);
  } catch (err) {
    console.warn(`  (skipping contributors for ${owner}/${repo}: ${err.message})`);
    return [];
  }
}

async function fetchFollowing(login, count = 20) {
  try {
    return await ghFetch(`/users/${login}/following?per_page=${count}`);
  } catch (err) {
    console.warn(`  (skipping following list for ${login}: ${err.message})`);
    return [];
  }
}

async function main() {
  const { COGNODB_URI, COGNODB_USER, COGNODB_PASSWORD } = process.env;
  if (!COGNODB_URI || !COGNODB_USER || !COGNODB_PASSWORD) {
    console.error("Missing COGNODB_URI / COGNODB_USER / COGNODB_PASSWORD. Copy .env.example to .env first.");
    process.exit(1);
  }

  const driver = neo4j.driver(COGNODB_URI, neo4j.auth.basic(COGNODB_USER, COGNODB_PASSWORD));
  await driver.verifyConnectivity();
  console.log("✓ Connected to CognoDB");

  const session = driver.session();
  const allContributorLogins = new Set();

  try {
    console.log("Creating constraints (idempotent)...");
    await session.run(`CREATE CONSTRAINT dev_login IF NOT EXISTS FOR (d:Developer) REQUIRE d.login IS UNIQUE`);
    await session.run(`CREATE CONSTRAINT repo_name IF NOT EXISTS FOR (r:Repository) REQUIRE r.fullName IS UNIQUE`);
    await session.run(`CREATE CONSTRAINT lang_name IF NOT EXISTS FOR (l:Language) REQUIRE l.name IS UNIQUE`);

    for (const language of LANGUAGES) {
      console.log(`\n=== ${language} ===`);
      const repos = await fetchTopRepos(language, REPOS_PER_LANGUAGE);
      console.log(`Found ${repos.length} repositories`);

      await session.run(`MERGE (:Language {name: $language})`, { language });

      for (const repo of repos) {
        console.log(`- ${repo.full_name} (★${repo.stargazers_count})`);

        await session.run(
          `
          MERGE (r:Repository {fullName: $fullName})
          SET r.name = $name, r.description = $description, r.stars = $stars,
              r.forks = $forks, r.url = $url, r.createdAt = $createdAt
          WITH r
          MATCH (l:Language {name: $language})
          MERGE (r)-[:WRITTEN_IN]->(l)
          MERGE (owner:Developer {login: $ownerLogin})
          ON CREATE SET owner.avatarUrl = $ownerAvatar, owner.isOrg = $ownerIsOrg
          MERGE (owner)-[:OWNS]->(r)
          `,
          {
            fullName: repo.full_name,
            name: repo.name,
            description: repo.description || null,
            stars: neo4j.int(repo.stargazers_count || 0),
            forks: neo4j.int(repo.forks_count || 0),
            url: repo.html_url,
            createdAt: repo.created_at,
            language,
            ownerLogin: repo.owner.login,
            ownerAvatar: repo.owner.avatar_url,
            ownerIsOrg: repo.owner.type === "Organization",
          }
        );

        const [owner, name] = repo.full_name.split("/");
        const contributors = await fetchContributors(owner, name, CONTRIBUTORS_PER_REPO);

        for (const c of contributors) {
          if (!c.login) continue; // skip anonymous contributors
          allContributorLogins.add(c.login);

          await session.run(
            `
            MERGE (d:Developer {login: $login})
            ON CREATE SET d.avatarUrl = $avatarUrl
            WITH d
            MATCH (r:Repository {fullName: $fullName})
            MERGE (d)-[c:CONTRIBUTES_TO]->(r)
            SET c.commits = $commits
            `,
            {
              login: c.login,
              avatarUrl: c.avatar_url,
              fullName: repo.full_name,
              commits: neo4j.int(c.contributions || 0),
            }
          );
        }
      }
    }

    // Enrich a sample of contributors with full profile fields + FOLLOWS
    // edges, so the "collaboration path" and "bridge developer" queries
    // have real social structure to traverse, not just shared repos.
    const sample = [...allContributorLogins].slice(0, FOLLOW_SAMPLE_SIZE);
    console.log(`\nEnriching ${sample.length} developer profiles + follow graph...`);

    for (const login of sample) {
      try {
        const profile = await ghFetch(`/users/${login}`);
        await session.run(
          `
          MERGE (d:Developer {login: $login})
          SET d.name = $name, d.followers = $followers, d.publicRepos = $publicRepos,
              d.bio = $bio, d.location = $location, d.avatarUrl = $avatarUrl
          `,
          {
            login,
            name: profile.name || null,
            followers: neo4j.int(profile.followers || 0),
            publicRepos: neo4j.int(profile.public_repos || 0),
            bio: profile.bio || null,
            location: profile.location || null,
            avatarUrl: profile.avatar_url,
          }
        );
      } catch (err) {
        console.warn(`  (skipping profile for ${login}: ${err.message})`);
        continue;
      }

      const following = await fetchFollowing(login, 15);
      for (const target of following) {
        // Only wire up FOLLOWS edges to developers already in our graph —
        // otherwise every seed run would balloon out to the entire GitHub
        // social graph.
        await session.run(
          `
          MATCH (a:Developer {login: $from}), (b:Developer {login: $to})
          MERGE (a)-[:FOLLOWS]->(b)
          `,
          { from: login, to: target.login }
        );
      }
      process.stdout.write(".");
    }

    console.log("\n\nDone. Summary:");
    const summary = await session.run(`
      MATCH (d:Developer) WITH count(d) AS developers
      MATCH (r:Repository) WITH developers, count(r) AS repositories
      MATCH (l:Language) WITH developers, repositories, count(l) AS languages
      MATCH ()-[c:CONTRIBUTES_TO]->() WITH developers, repositories, languages, count(c) AS contributions
      MATCH ()-[f:FOLLOWS]->()
      RETURN developers, repositories, languages, contributions, count(f) AS follows
    `);
    const r = summary.records[0];
    console.log({
      developers: r.get("developers").toNumber(),
      repositories: r.get("repositories").toNumber(),
      languages: r.get("languages").toNumber(),
      contributions: r.get("contributions").toNumber(),
      follows: r.get("follows").toNumber(),
    });
  } finally {
    await session.close();
    await driver.close();
  }
}

main().catch((err) => {
  console.error("\nSeed failed:", err.message);
  process.exit(1);
});
