/**
 * All Cypher lives here, in one place, as parameterized statements.
 * Nothing in this file ever concatenates user input into a query string —
 * every dynamic value flows through the `params` object on session.run().
 */

module.exports = {
  // ---------------------------------------------------------------------
  // Overview / stats for the empty state and header counters
  // ---------------------------------------------------------------------
  STATS: `
    MATCH (d:Developer) WITH count(d) AS developers
    MATCH (r:Repository) WITH developers, count(r) AS repositories
    MATCH (l:Language) WITH developers, repositories, count(l) AS languages
    MATCH ()-[c:CONTRIBUTES_TO]->() WITH developers, repositories, languages, count(c) AS contributions
    MATCH ()-[f:FOLLOWS]->()
    RETURN developers, repositories, languages, contributions, count(f) AS follows
  `,

  // ---------------------------------------------------------------------
  // Search: find a developer or repository by (partial, case-insensitive) name
  // ---------------------------------------------------------------------
  SEARCH_DEVELOPERS: `
    MATCH (d:Developer)
    WHERE toLower(d.login) CONTAINS toLower($term)
    RETURN d.login AS login, d.name AS name, d.avatarUrl AS avatarUrl, d.followers AS followers
    ORDER BY d.followers DESC
    LIMIT 10
  `,

  SEARCH_REPOSITORIES: `
    MATCH (r:Repository)
    WHERE toLower(r.fullName) CONTAINS toLower($term)
    RETURN r.fullName AS fullName, r.description AS description, r.stars AS stars, r.url AS url
    ORDER BY r.stars DESC
    LIMIT 10
  `,

  // ---------------------------------------------------------------------
  // One developer's neighborhood: their repos, languages, followers/following
  // (used to render the constellation graph around a chosen developer)
  // ---------------------------------------------------------------------
  DEVELOPER_NEIGHBORHOOD: `
    MATCH (d:Developer {login: $login})
    OPTIONAL MATCH (d)-[c:CONTRIBUTES_TO]->(r:Repository)
    OPTIONAL MATCH (r)-[:WRITTEN_IN]->(l:Language)
    OPTIONAL MATCH (d)-[:FOLLOWS]->(following:Developer)
    OPTIONAL MATCH (follower:Developer)-[:FOLLOWS]->(d)
    RETURN d,
           collect(DISTINCT { repo: r, commits: c.commits, language: l.name }) AS repos,
           collect(DISTINCT following.login) AS following,
           collect(DISTINCT follower.login) AS followers
  `,

  // ---------------------------------------------------------------------
  // Multi-hop #1: shortest collaboration path between two developers.
  // Two developers are "connected" if they contribute to the same repo, or
  // follow each other. This is the graph-native version of "how do I know
  // this person" — awkward in SQL because the path length is unbounded and
  // unknown ahead of time; here it's one variable-length pattern.
  // ---------------------------------------------------------------------
  SHORTEST_COLLABORATION_PATH: `
    MATCH (a:Developer {login: $fromLogin}), (b:Developer {login: $toLogin})
    MATCH path = shortestPath(
      (a)-[:CONTRIBUTES_TO|FOLLOWS*1..6]-(b)
    )
    RETURN [n IN nodes(path) | {
             label: head(labels(n)),
             key: coalesce(n.login, n.fullName),
             display: coalesce(n.name, n.login, n.fullName)
           }] AS nodes,
           [r IN relationships(path) | type(r)] AS relTypes,
           length(path) AS hops
  `,

  // ---------------------------------------------------------------------
  // Multi-hop #2: repo recommendations based on your network — "developers
  // who contribute to the same repos as you also contribute to..."
  // Collaborative filtering over a graph is a 2-hop traversal + aggregation.
  // In SQL this needs a self-join of the contributions table against itself
  // plus a NOT EXISTS to exclude repos you're already in — doable, but the
  // Cypher reads as what it means.
  // ---------------------------------------------------------------------
  RECOMMEND_REPOSITORIES: `
    MATCH (me:Developer {login: $login})-[:CONTRIBUTES_TO]->(shared:Repository)
          <-[:CONTRIBUTES_TO]-(peer:Developer)-[:CONTRIBUTES_TO]->(rec:Repository)
    WHERE NOT (me)-[:CONTRIBUTES_TO]->(rec)
    WITH rec, count(DISTINCT peer) AS peerCount, collect(DISTINCT peer.login)[0..5] AS sampleContributors
    RETURN rec.fullName AS fullName, rec.description AS description, rec.stars AS stars,
           rec.url AS url, peerCount, sampleContributors
    ORDER BY peerCount DESC, rec.stars DESC
    LIMIT 8
  `,

  // ---------------------------------------------------------------------
  // Multi-hop #3: "bridge" developers who connect two language communities —
  // people who contribute to repos in both language A and language B.
  // A 3-hop pattern (repo -> language, dev -> repo, twice) that would need
  // two separate joins plus an INTERSECT in SQL.
  // ---------------------------------------------------------------------
  BRIDGE_DEVELOPERS: `
    MATCH (d:Developer)-[:CONTRIBUTES_TO]->(:Repository)-[:WRITTEN_IN]->(langA:Language {name: $languageA})
    MATCH (d)-[:CONTRIBUTES_TO]->(:Repository)-[:WRITTEN_IN]->(langB:Language {name: $languageB})
    WITH d, langA, langB
    OPTIONAL MATCH (d)-[:CONTRIBUTES_TO]->(r:Repository)
    RETURN d.login AS login, d.name AS name, d.followers AS followers,
           collect(DISTINCT r.fullName)[0..6] AS repos
    ORDER BY d.followers DESC
    LIMIT 15
  `,

  // ---------------------------------------------------------------------
  // Language list for populating the "bridge developers" picker
  // ---------------------------------------------------------------------
  LANGUAGES: `
    MATCH (l:Language)<-[:WRITTEN_IN]-(r:Repository)
    RETURN l.name AS name, count(r) AS repoCount
    ORDER BY repoCount DESC
  `,

  // ---------------------------------------------------------------------
  // Full graph snapshot for the constellation visualization on load
  // (capped, so the free-tier c0 instance and the browser both stay happy)
  // ---------------------------------------------------------------------
  GRAPH_SNAPSHOT: `
    MATCH (d:Developer)-[c:CONTRIBUTES_TO]->(r:Repository)
    WITH d, c, r LIMIT $limit
    OPTIONAL MATCH (r)-[:WRITTEN_IN]->(l:Language)
    RETURN d.login AS devLogin, d.followers AS devFollowers,
           r.fullName AS repoName, r.stars AS repoStars,
           l.name AS language, c.commits AS commits
  `,
};
