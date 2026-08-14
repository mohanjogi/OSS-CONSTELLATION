const express = require("express");
const neo4j = require("neo4j-driver");
const { runQuery, checkConnection } = require("../db");
const Q = require("../queries");

const router = express.Router();

// Convert Neo4j integers (which come back as {low, high} objects) into
// plain JS numbers so JSON.stringify doesn't mangle them.
function unwrapInt(value) {
  if (neo4j.isInt(value)) return value.toNumber();
  return value;
}

function cleanNode(props) {
  if (!props) return null;
  const out = {};
  for (const [k, v] of Object.entries(props)) out[k] = unwrapInt(v);
  return out;
}

router.get("/health", async (_req, res) => {
  const status = await checkConnection();
  res.status(status.ok ? 200 : 503).json(status);
});

router.get("/stats", async (_req, res, next) => {
  try {
    const records = await runQuery(Q.STATS);
    if (records.length === 0) return res.json({ developers: 0, repositories: 0, languages: 0, contributions: 0, follows: 0 });
    const r = records[0];
    res.json({
      developers: unwrapInt(r.get("developers")),
      repositories: unwrapInt(r.get("repositories")),
      languages: unwrapInt(r.get("languages")),
      contributions: unwrapInt(r.get("contributions")),
      follows: unwrapInt(r.get("follows")),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/search", async (req, res, next) => {
  const term = (req.query.q || "").trim();
  if (term.length < 2) return res.json({ developers: [], repositories: [] });

  try {
    const [devRecords, repoRecords] = await Promise.all([
      runQuery(Q.SEARCH_DEVELOPERS, { term }),
      runQuery(Q.SEARCH_REPOSITORIES, { term }),
    ]);

    res.json({
      developers: devRecords.map((r) => ({
        login: r.get("login"),
        name: r.get("name"),
        avatarUrl: r.get("avatarUrl"),
        followers: unwrapInt(r.get("followers")),
      })),
      repositories: repoRecords.map((r) => ({
        fullName: r.get("fullName"),
        description: r.get("description"),
        stars: unwrapInt(r.get("stars")),
        url: r.get("url"),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/developer/:login", async (req, res, next) => {
  try {
    const records = await runQuery(Q.DEVELOPER_NEIGHBORHOOD, { login: req.params.login });
    if (records.length === 0 || !records[0].get("d")) {
      return res.status(404).json({ error: `No developer found with login "${req.params.login}"` });
    }
    const r = records[0];
    const dev = cleanNode(r.get("d").properties);
    const repos = r
      .get("repos")
      .filter((entry) => entry.repo)
      .map((entry) => ({
        ...cleanNode(entry.repo.properties),
        commits: unwrapInt(entry.commits),
        language: entry.language,
      }));

    res.json({
      developer: dev,
      repositories: repos,
      following: r.get("following").filter(Boolean),
      followers: r.get("followers").filter(Boolean),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/path", async (req, res, next) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: "Query params 'from' and 'to' (developer logins) are required" });

  try {
    const records = await runQuery(Q.SHORTEST_COLLABORATION_PATH, { fromLogin: from, toLogin: to });
    if (records.length === 0) {
      return res.json({ found: false, message: `No connection found between ${from} and ${to} within 6 hops.` });
    }
    const r = records[0];
    res.json({
      found: true,
      hops: unwrapInt(r.get("hops")),
      nodes: r.get("nodes"),
      relationshipTypes: r.get("relTypes"),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/recommendations/:login", async (req, res, next) => {
  try {
    const records = await runQuery(Q.RECOMMEND_REPOSITORIES, { login: req.params.login });
    res.json({
      recommendations: records.map((r) => ({
        fullName: r.get("fullName"),
        description: r.get("description"),
        stars: unwrapInt(r.get("stars")),
        url: r.get("url"),
        peerCount: unwrapInt(r.get("peerCount")),
        sampleContributors: r.get("sampleContributors"),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/languages", async (_req, res, next) => {
  try {
    const records = await runQuery(Q.LANGUAGES);
    res.json({
      languages: records.map((r) => ({ name: r.get("name"), repoCount: unwrapInt(r.get("repoCount")) })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/bridges", async (req, res, next) => {
  const { languageA, languageB } = req.query;
  if (!languageA || !languageB) {
    return res.status(400).json({ error: "Query params 'languageA' and 'languageB' are required" });
  }
  try {
    const records = await runQuery(Q.BRIDGE_DEVELOPERS, { languageA, languageB });
    res.json({
      developers: records.map((r) => ({
        login: r.get("login"),
        name: r.get("name"),
        followers: unwrapInt(r.get("followers")),
        repos: r.get("repos"),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/snapshot", async (req, res, next) => {
  const limit = neo4j.int(Math.min(parseInt(req.query.limit, 10) || 150, 500));
  try {
    const records = await runQuery(Q.GRAPH_SNAPSHOT, { limit });
    res.json({
      edges: records.map((r) => ({
        devLogin: r.get("devLogin"),
        devFollowers: unwrapInt(r.get("devFollowers")),
        repoName: r.get("repoName"),
        repoStars: unwrapInt(r.get("repoStars")),
        language: r.get("language"),
        commits: unwrapInt(r.get("commits")),
      })),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
