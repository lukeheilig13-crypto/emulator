require("dotenv").config();
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { Pool } = require("pg");
const { S3Client, PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const required = ["DATABASE_URL", "JWT_SECRET", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
const missing = required.filter(k => !process.env[k]);
if (missing.length) {
  console.error("Missing required environment variables:", missing.join(", "));
  process.exit(1);
}
if (process.env.JWT_SECRET.length < 32) {
  console.error("JWT_SECRET must be at least 32 characters.");
  process.exit(1);
}

const app = express();
const port = process.env.PORT || 3000;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const s3 = new S3Client({
  region: process.env.S3_REGION || "us-east-005",
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
  }
});
const BUCKET = process.env.S3_BUCKET;
const MAX_ROM_BYTES = Number(process.env.MAX_ROM_MB || 512) * 1024 * 1024;
const MAX_SAVE_BYTES = 16 * 1024 * 1024;
const allowedRomExt = new Set([".3ds", ".nds", ".sfc", ".smc", ".nes", ".iso", ".gcm", ".ciso", ".gba", ".gbc", ".gb"]);
const allowedSaveExt = new Set([".sav"]);

app.disable("x-powered-by");

app.use(helmet({
  crossOriginResourcePolicy: { policy: "same-site" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "'wasm-unsafe-eval'",
        "https://cdn.emulatorjs.org"
      ],
      styleSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://cdn.emulatorjs.org"
      ],
      imgSrc: [
        "'self'",
        "data:",
        "blob:",
        "https://cdn.emulatorjs.org"
      ],
      connectSrc: [
        "'self'",
        "https://cdn.emulatorjs.org"
      ],
      workerSrc: [
        "'self'",
        "blob:",
        "https://cdn.emulatorjs.org"
      ],
      mediaSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"]
    }
  }
}));

app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rv_users (
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS rv_games (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES rv_users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      system TEXT NOT NULL,
      file_name TEXT NOT NULL,
      rom_key TEXT NOT NULL,
      rom_size BIGINT NOT NULL DEFAULT 0,
      save_key TEXT,
      save_file_name TEXT,
      save_size BIGINT,
      favorite BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS rv_games_user_created ON rv_games(user_id, created_at DESC);
  `);
}

function issueToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
}
function setAuthCookie(res, token) {
  res.cookie("rv_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}
function auth(req, res, next) {
  const token = req.cookies.rv_session;
  if (!token) return res.status(401).json({ error: "Please sign in." });
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.clearCookie("rv_session", { path: "/" });
    return res.status(401).json({ error: "Your session expired. Please sign in again." });
  }
}
function cleanName(name) {
  return String(name || "upload").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}
function extOf(name) {
  const i = String(name).lastIndexOf(".");
  return i >= 0 ? String(name).slice(i).toLowerCase() : "";
}
function fail(res, err, status = 400) {
  console.error(err);
  return res.status(status).json({ error: err.message || "Something went wrong." });
}

app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true, service: "RETROVERSE ONLINE" }); }
  catch { res.status(503).json({ ok: false, error: "Database unavailable" }); }
});

app.post("/api/auth/register", authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
    if (password.length < 10) return res.status(400).json({ error: "Use a password with at least 10 characters." });
    const id = crypto.randomUUID();
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query("INSERT INTO rv_users(id,email,password_hash) VALUES($1,$2,$3) RETURNING id,email", [id, email, hash]);
    setAuthCookie(res, issueToken(result.rows[0]));
    res.json({ user: result.rows[0] });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "An account with that email already exists." });
    fail(res, e, 500);
  }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const result = await pool.query("SELECT id,email,password_hash FROM rv_users WHERE email=$1", [email]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: "Email or password is incorrect." });
    setAuthCookie(res, issueToken(user));
    res.json({ user: { id: user.id, email: user.email } });
  } catch (e) { fail(res, e, 500); }
});

app.post("/api/auth/logout", (_req, res) => {
  res.clearCookie("rv_session", { path: "/" });
  res.json({ ok: true });
});

app.get("/api/auth/me", auth, (req, res) => res.json({ user: { id: req.user.sub, email: req.user.email } }));

app.get("/api/games", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id,title,system,file_name,rom_size,save_file_name,save_size,
       (save_key IS NOT NULL) AS has_save,favorite,created_at,updated_at
       FROM rv_games WHERE user_id=$1 ORDER BY favorite DESC, title ASC`,
      [req.user.sub]
    );
    res.json({ games: result.rows });
  } catch (e) { fail(res, e, 500); }
});


// Upload ROMs and save files through Render to Backblaze.
app.post(
  "/api/uploads/direct",
  auth,
  express.raw({ type: "application/octet-stream", limit: MAX_ROM_BYTES }),
  async (req, res) => {
    try {
      const { gameId, kind, fileName } = req.query;
      const safeName = cleanName(fileName);
      const ext = extOf(safeName);
      const bytes = req.body?.length || 0;

      if (!/^[0-9a-f-]{36}$/i.test(String(gameId || ""))) {
        return res.status(400).json({ error: "Invalid game ID." });
      }
      if (!["rom", "save"].includes(kind)) {
        return res.status(400).json({ error: "Invalid upload type." });
      }
      if (!bytes) {
        return res.status(400).json({ error: "The selected file is empty." });
      }
      if (kind === "rom" && (!allowedRomExt.has(ext) || bytes > MAX_ROM_BYTES)) {
        return res.status(400).json({ error: "Unsupported ROM file or file too large." });
      }
      if (kind === "save" && (!allowedSaveExt.has(ext) || bytes > MAX_SAVE_BYTES)) {
        return res.status(400).json({ error: "Save files must be .sav and 16 MB or smaller." });
      }

      if (kind === "save") {
        const owned = await pool.query(
          "SELECT id FROM rv_games WHERE id=$1 AND user_id=$2",
          [gameId, req.user.sub]
        );
        if (!owned.rowCount) {
          return res.status(404).json({ error: "Game not found in your library." });
        }
      }

      const key = `users/${req.user.sub}/roms/${gameId}/${kind === "rom" ? "rom" : "saves"}/${safeName}`;

      await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: req.body,
        ContentType: "application/octet-stream",
        ContentLength: bytes
      }));

      res.json({ key, fileName: safeName, size: bytes });
    } catch (e) {
      fail(res, e, 500);
    }
  }
);

app.post("/api/games", auth, async (req, res) => {
  try {
    const { id, title, system, fileName, romKey, romSize } = req.body || {};
    if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return res.status(400).json({ error: "Invalid game ID." });
    if (!String(title || "").trim() || !String(system || "").trim() || !String(fileName || "").trim() || !String(romKey || "").startsWith(`users/${req.user.sub}/roms/${id}/rom/`)) {
      return res.status(400).json({ error: "Missing or invalid game details." });
    }
    const result = await pool.query(
      `INSERT INTO rv_games(id,user_id,title,system,file_name,rom_key,rom_size)
       VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,system=EXCLUDED.system,file_name=EXCLUDED.file_name,rom_key=EXCLUDED.rom_key,rom_size=EXCLUDED.rom_size,updated_at=NOW()
       WHERE rv_games.user_id=EXCLUDED.user_id
       RETURNING id,title,system,file_name,rom_size`,
      [id, req.user.sub, String(title).trim().slice(0,100), String(system).slice(0,40), cleanName(fileName), romKey, Number(romSize) || 0]
    );
    res.json({ game: result.rows[0] });
  } catch (e) { fail(res, e, 500); }
});

app.post("/api/games/:id/save", auth, async (req, res) => {
  try {
    const { key, fileName, size } = req.body || {};
    const prefix = `users/${req.user.sub}/roms/${req.params.id}/saves/`;
    if (!String(key || "").startsWith(prefix) || extOf(fileName) !== ".sav") return res.status(400).json({ error: "Invalid save file." });
    const result = await pool.query(
      `UPDATE rv_games SET save_key=$1,save_file_name=$2,save_size=$3,updated_at=NOW()
       WHERE id=$4 AND user_id=$5 RETURNING id`,
      [key, cleanName(fileName), Number(size) || 0, req.params.id, req.user.sub]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Game not found." });
    res.json({ ok: true });
  } catch (e) { fail(res, e, 500); }
});

app.get("/api/games/:id/file/:kind", auth, async (req, res) => {
  try {
    if (!["rom", "save"].includes(req.params.kind)) return res.status(400).json({ error: "Invalid file type." });
    const result = await pool.query("SELECT rom_key,file_name,save_key,save_file_name FROM rv_games WHERE id=$1 AND user_id=$2", [req.params.id, req.user.sub]);
    if (!result.rowCount) return res.status(404).json({ error: "Game not found." });
    const game = result.rows[0];
    const key = req.params.kind === "rom" ? game.rom_key : game.save_key;
    const name = req.params.kind === "rom" ? game.file_name : game.save_file_name;
    if (!key) return res.status(404).json({ error: "No save file has been uploaded for this game yet." });
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key, ResponseContentDisposition: `attachment; filename="${cleanName(name)}"` }), { expiresIn: 300 });
    res.json({ url, fileName: name });
  } catch (e) { fail(res, e, 500); }
});

app.get("/api/games/:id/play", auth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT rom_key,file_name FROM rv_games WHERE id=$1 AND user_id=$2",
      [req.params.id, req.user.sub]
    );

    if (!result.rowCount) {
      return res.status(404).json({ error: "Game not found." });
    }

    const game = result.rows[0];

    if (!game.rom_key) {
      return res.status(404).json({ error: "ROM file not found." });
    }

    const object = await s3.send(new GetObjectCommand({
      Bucket: BUCKET,
      Key: game.rom_key
    }));

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "no-store");

    if (object.ContentLength) {
      res.setHeader("Content-Length", object.ContentLength);
    }

    object.Body.pipe(res);
  } catch (e) {
    if (!res.headersSent) {
      fail(res, e, 500);
    } else {
      res.destroy(e);
    }
  }
});

app.patch("/api/games/:id/favorite", auth, async (req, res) => {
  try {
    const result = await pool.query("UPDATE rv_games SET favorite=$1,updated_at=NOW() WHERE id=$2 AND user_id=$3 RETURNING id,favorite", [!!req.body.favorite, req.params.id, req.user.sub]);
    if (!result.rowCount) return res.status(404).json({ error: "Game not found." });
    res.json({ game: result.rows[0] });
  } catch (e) { fail(res, e, 500); }
});

app.delete("/api/games/:id", auth, async (req, res) => {
  try {
    const result = await pool.query("DELETE FROM rv_games WHERE id=$1 AND user_id=$2 RETURNING id", [req.params.id, req.user.sub]);
    if (!result.rowCount) return res.status(404).json({ error: "Game not found." });
    // Objects are left in private storage for now to avoid accidental permanent data loss.
    res.json({ ok: true, note: "Library record removed. Stored files were retained." });
  } catch (e) { fail(res, e, 500); }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

initDb().then(() => {
  app.listen(port, () => console.log(`RETROVERSE ONLINE listening on ${port}`));
}).catch(err => {
  console.error("Database initialization failed:", err);
  process.exit(1);
});
