const neo4j = require("neo4j-driver");

let driver = null;
let connectionError = null;

/**
 * CognoDB speaks openCypher over Bolt, so the official Neo4j driver works
 * unmodified — we just point it at the CognoDB URI. The driver is created
 * once and reused; individual sessions are opened per-request in routes.
 */
function getDriver() {
  if (driver) return driver;

  const { COGNODB_URI, COGNODB_USER, COGNODB_PASSWORD } = process.env;

  if (!COGNODB_URI || !COGNODB_USER || !COGNODB_PASSWORD) {
    connectionError =
      "Missing COGNODB_URI / COGNODB_USER / COGNODB_PASSWORD. Copy .env.example to .env and fill in " +
      "the connection details from console.cognodb.com.";
    return null;
  }

  try {
    driver = neo4j.driver(
      COGNODB_URI,
      neo4j.auth.basic(COGNODB_USER, COGNODB_PASSWORD),
      { maxConnectionPoolSize: 10 }
    );
  } catch (err) {
    connectionError = `Failed to construct driver: ${err.message}`;
    driver = null;
  }

  return driver;
}

/** Verifies connectivity without throwing; used by /api/health. */
async function checkConnection() {
  const d = getDriver();
  if (!d) return { ok: false, error: connectionError };

  try {
    await d.verifyConnectivity();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Runs a Cypher statement with parameters (never string-concatenated) in a
 * fresh session, and always closes the session afterwards.
 */
async function runQuery(cypher, params = {}) {
  const d = getDriver();
  if (!d) {
    const err = new Error(connectionError || "Database driver not initialized");
    err.code = "DB_UNAVAILABLE";
    throw err;
  }

  const session = d.session();
  try {
    const result = await session.run(cypher, params);
    return result.records;
  } catch (err) {
    // Tag connectivity-type failures so the route layer can return a clean
    // 503 instead of a generic 500. neo4j-driver sets `err.code` to things
    // like "ServiceUnavailable"; connection-refused/DNS failures surface
    // inside err.message instead.
    if (
      err.code === "ServiceUnavailable" ||
      /ServiceUnavailable|ECONNREFUSED|ENOTFOUND|Failed to connect|WebSocketConnectionError/i.test(err.message || "")
    ) {
      err.code = "DB_UNAVAILABLE";
    }
    throw err;
  } finally {
    await session.close();
  }
}

async function closeDriver() {
  if (driver) {
    await driver.close();
    driver = null;
  }
}

module.exports = { getDriver, checkConnection, runQuery, closeDriver };
