import express from "express";
import multer from "multer";
import { promises as fs } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "devices.json");
const DISPLAYS_DIR = path.join(DATA_DIR, "displays");
const IMAGES_DIR = path.join(DATA_DIR, "images");
const PORT = process.env.PORT || 4590;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASS = process.env.ADMIN_PASS;
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");

const app = express();
app.use(express.json({ limit: "2mb" }));

const displayUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
    cb(null, allowed.has(file.mimetype));
  },
});

// Public assets intentionally have no dashboard authentication so Displayer devices
// can fetch them directly. Set PUBLIC_BASE_URL to the LAN/public URL of this server.
app.use("/media/images", express.static(IMAGES_DIR, {
  fallthrough: false,
  maxAge: "1h",
  index: false,
}));
app.get("/display-files/:filename", async (req, res, next) => {
  try {
    const filename = safeFilename(req.params.filename);
    if (!filename || !filename.toLowerCase().endsWith(".json")) {
      return res.status(404).end();
    }
    const file = await fs.readFile(path.join(DISPLAYS_DIR, filename), "utf8");
    res.type("application/json").set("Cache-Control", "no-cache, no-store, must-revalidate").send(file);
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).end();
    next(err);
  }
});

// ---- Optional HTTP Basic Auth (set ADMIN_USER + ADMIN_PASS env vars to enable) ----
if (ADMIN_USER && ADMIN_PASS) {
  app.use((req, res, next) => {
    const header = req.headers.authorization || "";
    const [scheme, encoded] = header.split(" ");
    if (scheme === "Basic" && encoded) {
      const [user, pass] = Buffer.from(encoded, "base64").toString().split(":");
      if (user === ADMIN_USER && pass === ADMIN_PASS) return next();
    }
    res.set("WWW-Authenticate", 'Basic realm="Displayer Admin"');
    res.status(401).send("Authentication required");
  });
}

// ---- Device persistence ----
async function readDevices() {
  try {
    const raw = await fs.readFile(DATA_FILE, "utf-8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function writeDevices(devices) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify(devices, null, 2));
}

async function ensureContentDirs() {
  await Promise.all([
    fs.mkdir(DATA_DIR, { recursive: true }),
    fs.mkdir(DISPLAYS_DIR, { recursive: true }),
    fs.mkdir(IMAGES_DIR, { recursive: true }),
  ]);
}

function findDevice(devices, id) {
  const device = devices.find((d) => d.id === id);
  if (!device) {
    const err = new Error("Device not found");
    err.status = 404;
    throw err;
  }
  return device;
}

function deviceBaseUrl(device) {
  return `http://${device.host}:${device.port}`;
}

function safeFilename(value) {
  const decoded = decodeURIComponent(String(value || ""));
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(decoded)) return null;
  return decoded;
}

function normalizeDisplayFilename(value) {
  let filename = String(value || "").trim();
  if (!filename) filename = "display.json";
  filename = path.basename(filename).replace(/[^a-zA-Z0-9._-]+/g, "-");
  if (!filename.toLowerCase().endsWith(".json")) filename += ".json";
  if (filename === ".json") filename = "display.json";
  return filename;
}

function publicUrl(req, pathname) {
  if (PUBLIC_BASE_URL) return `${PUBLIC_BASE_URL}${pathname}`;
  const host = req.get("host");
  const protocol = req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;
  return `${protocol}://${host}${pathname}`;
}

// Displayer's admin server expects plain GET/POST requests with a `secret` query param.
// We proxy from the server side so the browser never needs direct network access to
// each device and so we sidestep CORS entirely.
async function callDevice(device, pathAndQuery, options = {}) {
  const url = `${deviceBaseUrl(device)}${pathAndQuery}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 8000);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, body: text };
  } finally {
    clearTimeout(timeout);
  }
}

// ---- Server/content info ----
app.get("/api/info", async (req, res) => {
  await ensureContentDirs();
  res.json({
    publicBaseUrl: PUBLIC_BASE_URL || null,
    imageBaseUrl: publicUrl(req, "/media/images"),
    displayFileBaseUrl: publicUrl(req, "/display-files"),
  });
});

// ---- Device CRUD ----
app.get("/api/devices", async (req, res, next) => {
  try {
    const devices = await readDevices();
    res.json(devices.map(({ secret, ...rest }) => ({ ...rest, hasSecret: Boolean(secret) })));
  } catch (err) {
    next(err);
  }
});

app.post("/api/devices", async (req, res, next) => {
  try {
    const { name, host, port, secret } = req.body;
    if (!name || !host || !port || !secret) {
      return res.status(400).json({ error: "name, host, port and secret are all required" });
    }
    const devices = await readDevices();
    const device = { id: crypto.randomUUID(), name, host, port: Number(port), secret };
    devices.push(device);
    await writeDevices(devices);
    const { secret: _s, ...safe } = device;
    res.status(201).json({ ...safe, hasSecret: true });
  } catch (err) {
    next(err);
  }
});

app.put("/api/devices/:id", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const { name, host, port, secret } = req.body;
    if (name !== undefined) device.name = name;
    if (host !== undefined) device.host = host;
    if (port !== undefined) device.port = Number(port);
    if (secret) device.secret = secret;
    await writeDevices(devices);
    const { secret: _s, ...safe } = device;
    res.json({ ...safe, hasSecret: true });
  } catch (err) {
    next(err);
  }
});

app.delete("/api/devices/:id", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const next_ = devices.filter((d) => d.id !== req.params.id);
    if (next_.length === devices.length) return res.status(404).json({ error: "Device not found" });
    await writeDevices(next_);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ---- Display file library ----
async function listDisplayFiles() {
  await ensureContentDirs();
  const names = (await fs.readdir(DISPLAYS_DIR))
    .filter((name) => name.toLowerCase().endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));
  return Promise.all(names.map(async (name) => {
    const stat = await fs.stat(path.join(DISPLAYS_DIR, name));
    return { name, size: stat.size, updatedAt: stat.mtime.toISOString() };
  }));
}

app.get("/api/display-files", async (req, res, next) => {
  try {
    const files = await listDisplayFiles();
    res.json(files.map((file) => ({
      ...file,
      url: publicUrl(req, `/display-files/${encodeURIComponent(file.name)}`),
    })));
  } catch (err) {
    next(err);
  }
});

app.get("/api/display-files/:filename", async (req, res, next) => {
  try {
    const filename = safeFilename(req.params.filename);
    if (!filename || !filename.toLowerCase().endsWith(".json")) {
      return res.status(400).json({ error: "Invalid display filename" });
    }
    const content = await fs.readFile(path.join(DISPLAYS_DIR, filename), "utf8");
    res.json({ name: filename, content });
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Display file not found" });
    next(err);
  }
});

app.post("/api/display-files", async (req, res, next) => {
  try {
    const { name, content } = req.body;
    if (content === undefined) return res.status(400).json({ error: "content is required" });
    const filename = normalizeDisplayFilename(name);
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      return res.status(400).json({ error: `Invalid JSON: ${err.message}` });
    }
    const normalized = JSON.stringify(parsed, null, 2) + "\n";
    await ensureContentDirs();
    await fs.writeFile(path.join(DISPLAYS_DIR, filename), normalized, "utf8");
    const stat = await fs.stat(path.join(DISPLAYS_DIR, filename));
    res.status(201).json({
      name: filename,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      url: publicUrl(req, `/display-files/${encodeURIComponent(filename)}`),
    });
  } catch (err) {
    next(err);
  }
});

app.put("/api/display-files/:filename", async (req, res, next) => {
  try {
    const oldName = safeFilename(req.params.filename);
    if (!oldName || !oldName.toLowerCase().endsWith(".json")) {
      return res.status(400).json({ error: "Invalid display filename" });
    }
    const { name, content } = req.body;
    if (content === undefined) return res.status(400).json({ error: "content is required" });

    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      return res.status(400).json({ error: `Invalid JSON: ${err.message}` });
    }

    const newName = normalizeDisplayFilename(name || oldName);
    await ensureContentDirs();
    await fs.writeFile(path.join(DISPLAYS_DIR, newName), JSON.stringify(parsed, null, 2) + "\n", "utf8");
    if (newName !== oldName) {
      try { await fs.unlink(path.join(DISPLAYS_DIR, oldName)); } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    const stat = await fs.stat(path.join(DISPLAYS_DIR, newName));
    res.json({
      name: newName,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      url: publicUrl(req, `/display-files/${encodeURIComponent(newName)}`),
    });
  } catch (err) {
    next(err);
  }
});

app.delete("/api/display-files/:filename", async (req, res, next) => {
  try {
    const filename = safeFilename(req.params.filename);
    if (!filename || !filename.toLowerCase().endsWith(".json")) {
      return res.status(400).json({ error: "Invalid display filename" });
    }
    await fs.unlink(path.join(DISPLAYS_DIR, filename));
    res.status(204).end();
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Display file not found" });
    next(err);
  }
});

// Import an existing display file into the library.
app.post("/api/display-files/import", displayUpload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "file is required" });
    const text = req.file.buffer.toString("utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return res.status(400).json({ error: `Invalid JSON: ${err.message}` });
    }
    const filename = normalizeDisplayFilename(req.file.originalname);
    await ensureContentDirs();
    await fs.writeFile(path.join(DISPLAYS_DIR, filename), JSON.stringify(parsed, null, 2) + "\n", "utf8");
    const stat = await fs.stat(path.join(DISPLAYS_DIR, filename));
    res.status(201).json({
      name: filename,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      url: publicUrl(req, `/display-files/${encodeURIComponent(filename)}`),
    });
  } catch (err) {
    next(err);
  }
});

// ---- Hosted image library ----
const MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

app.get("/api/images", async (req, res, next) => {
  try {
    await ensureContentDirs();
    const names = (await fs.readdir(IMAGES_DIR))
      .filter((name) => /^[a-f0-9-]+\.(jpg|png|gif|webp)$/i.test(name))
      .sort();
    const images = await Promise.all(names.map(async (name) => {
      const stat = await fs.stat(path.join(IMAGES_DIR, name));
      return {
        name,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
        url: publicUrl(req, `/media/images/${encodeURIComponent(name)}`),
      };
    }));
    res.json(images);
  } catch (err) {
    next(err);
  }
});

app.post("/api/images", imageUpload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Choose a JPEG, PNG, GIF, or WebP image." });
    }
    const ext = MIME_EXTENSIONS[req.file.mimetype];
    if (!ext) return res.status(400).json({ error: "Unsupported image type." });
    await ensureContentDirs();
    const filename = `${crypto.randomUUID()}${ext}`;
    await fs.writeFile(path.join(IMAGES_DIR, filename), req.file.buffer);
    res.status(201).json({
      name: filename,
      size: req.file.size,
      url: publicUrl(req, `/media/images/${encodeURIComponent(filename)}`),
    });
  } catch (err) {
    next(err);
  }
});

app.delete("/api/images/:filename", async (req, res, next) => {
  try {
    const filename = safeFilename(req.params.filename);
    if (!filename || !/^[a-f0-9-]+\.(jpg|png|gif|webp)$/i.test(filename)) {
      return res.status(400).json({ error: "Invalid image filename" });
    }
    await fs.unlink(path.join(IMAGES_DIR, filename));
    res.status(204).end();
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Image not found" });
    next(err);
  }
});

// ---- Device actions ----
app.get("/api/devices/:id/ping", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const result = await callDevice(device, `/admin?secret=${encodeURIComponent(device.secret)}`, {
      timeoutMs: 4000,
    });
    res.json({ reachable: true, status: result.status });
  } catch (err) {
    if (err.name === "AbortError" || err.code === "ECONNREFUSED" || err.code === "EHOSTUNREACH") {
      return res.json({ reachable: false });
    }
    if (err.status === 404) return next(err);
    res.json({ reachable: false });
  }
});

app.post("/api/devices/:id/send-display/:filename", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const filename = safeFilename(req.params.filename);
    if (!filename || !filename.toLowerCase().endsWith(".json")) {
      return res.status(400).json({ error: "Invalid display filename" });
    }
    const buffer = await fs.readFile(path.join(DISPLAYS_DIR, filename));
    const form = new FormData();
    form.append("data", new Blob([buffer], { type: "application/json" }), filename);

    const url = `${deviceBaseUrl(device)}/admin/display?secret=${encodeURIComponent(device.secret)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const r = await fetch(url, { method: "POST", body: form, signal: controller.signal }).finally(() =>
      clearTimeout(timeout)
    );
    const body = await r.text().catch(() => "");
    res.status(r.ok ? 200 : 502).json({ ok: r.ok, status: r.status, body });
  } catch (err) {
    if (err.code === "ENOENT") return res.status(404).json({ error: "Display file not found" });
    next(err);
  }
});

app.post("/api/devices/:id/load-url", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "url is required" });
    const q = `secret=${encodeURIComponent(device.secret)}&url=${encodeURIComponent(url)}`;
    const result = await callDevice(device, `/admin?${q}`);
    res.status(result.ok ? 200 : 502).json({ ok: result.ok, status: result.status, body: result.body });
  } catch (err) {
    next(err);
  }
});

app.post("/api/devices/:id/upload", displayUpload.single("file"), async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    if (!req.file) return res.status(400).json({ error: "file is required" });

    const form = new FormData();
    form.append("data", new Blob([req.file.buffer]), req.file.originalname || "display.json");

    const url = `${deviceBaseUrl(device)}/admin/display?secret=${encodeURIComponent(device.secret)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const r = await fetch(url, { method: "POST", body: form, signal: controller.signal }).finally(() =>
      clearTimeout(timeout)
    );
    const body = await r.text().catch(() => "");
    res.status(r.ok ? 200 : 502).json({ ok: r.ok, status: r.status, body });
  } catch (err) {
    next(err);
  }
});

app.post("/api/devices/:id/weather-key", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const { apiKey } = req.body;
    if (!apiKey) return res.status(400).json({ error: "apiKey is required" });
    const q = `secret=${encodeURIComponent(device.secret)}&open-weather-api-key=${encodeURIComponent(apiKey)}`;
    const result = await callDevice(device, `/admin?${q}`);
    res.status(result.ok ? 200 : 502).json({ ok: result.ok, status: result.status, body: result.body });
  } catch (err) {
    next(err);
  }
});

app.post("/api/devices/:id/stop", async (req, res, next) => {
  try {
    const devices = await readDevices();
    const device = findDevice(devices, req.params.id);
    const q = `secret=${encodeURIComponent(device.secret)}&kill-server`;
    const result = await callDevice(device, `/admin?${q}`);
    res.status(result.ok ? 200 : 502).json({ ok: result.ok, status: result.status, body: result.body });
  } catch (err) {
    next(err);
  }
});

// ---- Static frontend ----
app.use(express.static(path.join(__dirname, "public")));

app.use((err, req, res, next) => {
  console.error(err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "File is too large (20 MB max)." : err.message });
  }
  res.status(err.status || 500).json({ error: err.message || "Internal error" });
});

ensureContentDirs().catch((err) => console.error("Could not initialize content directories:", err));

app.listen(PORT, () => {
  console.log(`Displayer admin running at http://localhost:${PORT}`);
  if (!(ADMIN_USER && ADMIN_PASS)) {
    console.log("Note: no ADMIN_USER/ADMIN_PASS set — this interface is unauthenticated. See README.");
  }
  if (PUBLIC_BASE_URL) console.log(`Hosted content base URL: ${PUBLIC_BASE_URL}`);
  else console.log("Hosted content URLs are derived from the request host. Set PUBLIC_BASE_URL for device-facing/LAN deployments.");
});
