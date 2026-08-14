require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const { checkConnection, closeDriver } = require("./db");
const graphRoutes = require("./routes/graph");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use("/api", graphRoutes);
app.use(express.static(path.join(__dirname, "..", "client")));

// Centralized error handler: a database that's unreachable (wrong
// credentials, instance paused, network blip) should produce a clear 503
// with a helpful message instead of a stack trace or a hang.
app.use((err, _req, res, _next) => {
  const isDbError =
    err.code === "DB_UNAVAILABLE" ||
    err.code === "ServiceUnavailable" ||
    /ServiceUnavailable|ECONNREFUSED|ENOTFOUND|Failed to connect|WebSocketConnectionError/i.test(err.message || "");
  console.error(err);
  res.status(isDbError ? 503 : 500).json({
    error: isDbError
      ? "Can't reach the CognoDB instance. Check COGNODB_URI / COGNODB_USER / COGNODB_PASSWORD in .env and that the instance is running."
      : "Unexpected server error.",
    detail: err.message,
  });
});

app.listen(PORT, async () => {
  console.log(`OSS Constellation server listening on http://localhost:${PORT}`);
  const status = await checkConnection();
  if (status.ok) {
    console.log("✓ Connected to CognoDB");
  } else {
    console.warn(`✗ Could not connect to CognoDB: ${status.error}`);
    console.warn("  The server will keep running; API calls will return 503 until this is fixed.");
  }
});

process.on("SIGINT", async () => {
  await closeDriver();
  process.exit(0);
});
