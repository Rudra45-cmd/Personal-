import "dotenv/config";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import nodemailer from "nodemailer";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(serverDir, "..");
const dataDir = path.resolve(process.env.PIXORA_DATA_DIR ?? path.join(rootDir, "data"));
const uploadDir = path.join(dataDir, "uploads");
const dbFile = path.join(dataDir, "pixora.json");
const port = Number(process.env.PORT ?? 3001);
const maxFileSize = 50 * 1024 * 1024;
const storageLimit = 5 * 1024 * 1024 * 1024;
const publicStorageLimit = 5 * 1024 * 1024 * 1024;
const trashRetentionMs = 30 * 24 * 60 * 60 * 1000;
const migrationUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } });

type User = { id: string; email: string; name: string; passwordHash: string; avatarPhotoId?: string | null; createdAt: string };
type Photo = {
  id: string; userId: string; filename: string; originalName: string; title: string; description: string;
  tags: string[]; size: number; mimeType: string; uploadedAt: string; favorite: boolean; deletedAt: string | null;
};
type Album = { id: string; userId: string; name: string; photoIds: string[]; coverId: string | null; createdAt: string; private: boolean };
type Session = { userId: string; tokenHash: string; expiresAt: number };
type Share = { token: string; userId: string; photoId: string; expiresAt: number | null; allowDownload: boolean; createdAt: string };
type ResetToken = { userId: string; tokenHash: string; expiresAt: number };
type Database = { users: User[]; photos: Photo[]; albums: Album[]; sessions: Session[]; shares: Share[]; resets: ResetToken[] };
type AuthedRequest = Request & { user?: User };

const emptyDb = (): Database => ({ users: [], photos: [], albums: [], sessions: [], shares: [], resets: [] });
let writeQueue = Promise.resolve();
let migrationInProgress = false;

async function loadDb(): Promise<Database> {
  await writeQueue;
  return readDbFile();
}

async function readDbFile(): Promise<Database> {
  try {
    return JSON.parse(await readFile(dbFile, "utf8")) as Database;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDb();
    throw error;
  }
}

function updateDb<T>(change: (db: Database) => T | Promise<T>): Promise<T> {
  const task = writeQueue.then(async () => {
    const db = await readDbFile();
    const result = await change(db);
    const tempFile = `${dbFile}.${randomUUID()}.tmp`;
    await writeFile(tempFile, JSON.stringify(db), { mode: 0o600 });
    await rename(tempFile, dbFile);
    return result;
  });
  writeQueue = task.then(() => undefined, () => undefined);
  return task;
}

async function purgeExpiredTrash() {
  const expired = await updateDb((db) => {
    const cutoff = Date.now() - trashRetentionMs;
    const removed = db.photos.filter((photo) => photo.deletedAt && new Date(photo.deletedAt).getTime() < cutoff);
    if (!removed.length) return removed;
    const removedIds = new Set(removed.map((photo) => photo.id));
    db.photos = db.photos.filter((photo) => !removedIds.has(photo.id));
    db.albums.forEach((album) => {
      album.photoIds = album.photoIds.filter((id) => !removedIds.has(id));
      if (album.coverId && removedIds.has(album.coverId)) album.coverId = album.photoIds[0] ?? null;
    });
    db.shares = db.shares.filter((share) => !removedIds.has(share.photoId));
    return removed;
  });
  await Promise.all(expired.map(removePhotoFile));
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const publicUser = ({ id, email, name, avatarPhotoId, createdAt }: User) => ({ id, email, name, avatarPhotoId: avatarPhotoId ?? null, avatarUrl: avatarPhotoId ? `/api/photos/${avatarPhotoId}/file` : null, createdAt });
const sessionCookie = (res: Response, token: string) => res.cookie("pixora_session", token, {
  httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 30 * 24 * 60 * 60 * 1000,
});
const photoPublic = (photo: Photo) => ({ ...photo, imageUrl: `/api/photos/${photo.id}/file` });
const photoGalleryPublic = (photo: Photo) => ({
  id: photo.id, originalName: photo.originalName, title: photo.title, description: photo.description,
  tags: photo.tags, size: photo.size, mimeType: photo.mimeType, uploadedAt: photo.uploadedAt,
  imageUrl: `/api/public/photos/${photo.id}/file`,
});

async function removePhotoFile(photo: Photo) {
  await unlink(path.join(uploadDir, photo.userId, photo.filename)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

const app = express();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
app.disable("x-powered-by");
app.set("trust proxy", 1);
const configuredFrontendOrigin = process.env.FRONTEND_URL?.replace(/\/+$/, "");
const allowedOrigins = new Set([configuredFrontendOrigin, "http://localhost:5173", "http://127.0.0.1:5173"].filter((origin): origin is string => Boolean(origin)));
app.use((req, res, next) => {
  const origin = req.get("Origin");
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") return res.sendStatus(!origin || allowedOrigins.has(origin) ? 204 : 403);
  next();
});
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data: https://images.unsplash.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  next();
});

const imageFileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const extension = path.extname(file.originalname).toLowerCase();
  const accepted = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic"]);
  cb(null, accepted.has(extension) && ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"].includes(file.mimetype));
};

const upload = multer({
  storage: multer.diskStorage({
    destination: async (req, _file, cb) => {
      const user = (req as AuthedRequest).user;
      if (!user) return cb(new Error("Authentication required"), "");
      const destination = path.join(uploadDir, user.id);
      try { await mkdir(destination, { recursive: true, mode: 0o700 }); cb(null, destination); }
      catch (error) { cb(error as Error, destination); }
    },
    filename: (_req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      cb(null, `${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: maxFileSize, files: 30 },
  fileFilter: imageFileFilter,
});

const publicUpload = multer({
  storage: multer.diskStorage({
    destination: async (_req, _file, cb) => {
      try { await mkdir(path.join(uploadDir, "public"), { recursive: true, mode: 0o700 }); cb(null, path.join(uploadDir, "public")); }
      catch (error) { cb(error as Error, ""); }
    },
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: maxFileSize, files: 10 },
  fileFilter: imageFileFilter,
});
const publicUploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.cookies.pixora_session as string | undefined;
  if (!token) return res.status(401).json({ error: "Please sign in to continue." });
  const db = await loadDb();
  const session = db.sessions.find((item) => item.tokenHash === hash(token) && item.expiresAt > Date.now());
  const user = session && db.users.find((item) => item.id === session.userId);
  if (!user) return res.status(401).json({ error: "Your session has expired. Please sign in again." });
  req.user = user;
  next();
}

function ownedPhoto(db: Database, userId: string, photoId: string, includeDeleted = false) {
  const photo = db.photos.find((item) => item.id === photoId && item.userId === userId && (includeDeleted || !item.deletedAt));
  return photo;
}

function routeParam(value: string | string[] | undefined) {
  return typeof value === "string" ? value : "";
}

function appOrigin(req: Request) {
  return (process.env.APP_URL ?? process.env.RENDER_EXTERNAL_URL ?? `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
}

function hasValidImageSignature(buffer: Buffer, mimeType: string) {
  if (mimeType === "image/jpeg") return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimeType === "image/png") return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === "image/webp") return buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  if (mimeType === "image/heic" || mimeType === "image/heif") return buffer.toString("ascii", 4, 8) === "ftyp";
  return false;
}

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.post("/api/admin/import", rateLimit({ windowMs: 15 * 60 * 1000, limit: 3, standardHeaders: true, legacyHeaders: false }), (req, res, next) => {
  const configuredToken = process.env.PIXORA_MIGRATION_TOKEN;
  const suppliedToken = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configuredToken || !suppliedToken || !timingSafeEqual(Buffer.from(hash(configuredToken)), Buffer.from(hash(suppliedToken)))) return res.status(404).json({ error: "Not found." });
  if (migrationInProgress) return res.status(409).json({ error: "A migration is already in progress." });
  migrationInProgress = true;
  migrationUpload.single("bundle")(req, res, async (error) => {
    const writtenFiles: string[] = [];
    try {
      if (error) return res.status(400).json({ error: error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? "The migration bundle must be smaller than 50 MB." : error.message });
      if (!req.file) return res.status(400).json({ error: "Attach a migration bundle." });
      const bundle = JSON.parse(req.file.buffer.toString("utf8")) as { database?: Database; files?: { path?: string; contentBase64?: string }[] };
      const database = bundle.database;
      if (!database || !Array.isArray(database.users) || !Array.isArray(database.photos) || !Array.isArray(database.albums) || !Array.isArray(database.sessions) || !Array.isArray(database.shares) || !Array.isArray(database.resets) || !Array.isArray(bundle.files)) {
        return res.status(400).json({ error: "The migration bundle has an invalid format." });
      }
      const existing = await loadDb();
      if (existing.users.length || existing.photos.length || existing.albums.length) return res.status(409).json({ error: "This hosted library already contains data and cannot be overwritten by a migration." });
      const fileMap = new Map<string, Buffer>();
      for (const item of bundle.files) {
        const relative = item.path;
        if (typeof relative !== "string" || !/^uploads\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(relative) || typeof item.contentBase64 !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.contentBase64)) {
          return res.status(400).json({ error: "The migration bundle contains an invalid file path or encoding." });
        }
        fileMap.set(relative, Buffer.from(item.contentBase64, "base64"));
      }
      for (const photo of database.photos) {
        const content = typeof photo.userId === "string" && typeof photo.filename === "string" ? fileMap.get(`uploads/${photo.userId}/${photo.filename}`) : undefined;
        if (!content || path.basename(photo.filename) !== photo.filename || content.length !== photo.size || !hasValidImageSignature(content, photo.mimeType)) {
          return res.status(400).json({ error: "A photo in the migration bundle is missing its original file." });
        }
      }
      for (const [relative, content] of fileMap) {
        const destination = path.resolve(dataDir, relative);
        if (!destination.startsWith(`${uploadDir}${path.sep}`)) return res.status(400).json({ error: "The migration bundle contains an invalid file path." });
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
        await writeFile(destination, content, { mode: 0o600, flag: "wx" });
        writtenFiles.push(destination);
      }
      await updateDb((current) => {
        if (current.users.length || current.photos.length || current.albums.length) throw new Error("Hosted library data was created during migration.");
        Object.assign(current, database);
      });
      process.env.PIXORA_MIGRATION_TOKEN = "";
      res.json({ importedUsers: database.users.length, importedPhotos: database.photos.length, importedFiles: fileMap.size });
    } catch (importError) {
      await Promise.all(writtenFiles.map((file) => unlink(file).catch((cleanupError: NodeJS.ErrnoException) => {
        if (cleanupError.code !== "ENOENT") throw cleanupError;
      })));
      next(importError);
    } finally {
      migrationInProgress = false;
    }
  });
});
app.post("/api/auth/register", authLimiter, async (req, res, next) => {
  try {
    const { email, name, password } = req.body as { email?: string; name?: string; password?: string };
    if (!email || !name?.trim() || !password || password.length < 10 || password.length > 128) {
      return res.status(400).json({ error: "Add your name, a valid email, and a password of at least 10 characters." });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return res.status(400).json({ error: "Enter a valid email address." });
    const result = await updateDb((db) => {
      if (db.users.some((user) => user.email === normalizedEmail)) return { error: "An account with that email already exists." as const };
      const user: User = { id: randomUUID(), email: normalizedEmail, name: name.trim().slice(0, 80), passwordHash: "", createdAt: new Date().toISOString() };
      const salt = randomBytes(16).toString("hex");
      user.passwordHash = `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
      db.users.push(user);
      const token = randomBytes(32).toString("base64url");
      db.sessions.push({ userId: user.id, tokenHash: hash(token), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 });
      return { user, token };
    });
    if ("error" in result) return res.status(409).json({ error: result.error });
    sessionCookie(res, result.token);
    res.status(201).json({ user: publicUser(result.user) });
  } catch (error) { next(error); }
});

app.post("/api/auth/login", authLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body as { email?: string; password?: string };
    const db = await loadDb();
    const user = db.users.find((item) => item.email === email?.trim().toLowerCase());
    const [salt, stored] = user?.passwordHash.split(":") ?? ["", ""];
    const candidate = salt && password ? scryptSync(password, salt, 64).toString("hex") : "";
    if (!user || !stored || candidate.length !== stored.length || !timingSafeEqual(Buffer.from(candidate), Buffer.from(stored))) {
      return res.status(401).json({ error: "That email and password combination wasn't recognized." });
    }
    const token = randomBytes(32).toString("base64url");
    await updateDb((current) => { current.sessions = current.sessions.filter((session) => session.userId !== user.id || session.expiresAt > Date.now()); current.sessions.push({ userId: user.id, tokenHash: hash(token), expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 }); });
    sessionCookie(res, token);
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

app.post("/api/auth/logout", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const token = req.cookies.pixora_session as string;
    await updateDb((db) => { db.sessions = db.sessions.filter((session) => session.tokenHash !== hash(token)); });
    res.clearCookie("pixora_session", { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/" });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.get("/api/auth/me", requireAuth, (req: AuthedRequest, res) => res.json({ user: publicUser(req.user!) }));
app.patch("/api/profile", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { avatarPhotoId } = req.body as { name?: string; avatarPhotoId?: string | null };
    const name = (req.body as { name?: string }).name?.trim();
    if (!name || name.length > 80) return res.status(400).json({ error: "Your name must be between 1 and 80 characters." });
    const user = await updateDb((db) => {
      const current = db.users.find((item) => item.id === req.user!.id)!;
      if (avatarPhotoId && !ownedPhoto(db, req.user!.id, avatarPhotoId)) return null;
      current.name = name;
      if (avatarPhotoId !== undefined) current.avatarPhotoId = avatarPhotoId;
      return current;
    });
    if (!user) return res.status(400).json({ error: "Choose an active photo from your library for your profile picture." });
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});
app.patch("/api/profile/password", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
    if (!currentPassword || !newPassword || newPassword.length < 10 || newPassword.length > 128) return res.status(400).json({ error: "Your new password must be at least 10 characters." });
    const result = await updateDb((db) => {
      const user = db.users.find((item) => item.id === req.user!.id)!;
      const [salt, stored] = user.passwordHash.split(":");
      const candidate = scryptSync(currentPassword, salt, 64).toString("hex");
      if (candidate.length !== stored.length || !timingSafeEqual(Buffer.from(candidate), Buffer.from(stored))) return false;
      const nextSalt = randomBytes(16).toString("hex");
      user.passwordHash = `${nextSalt}:${scryptSync(newPassword, nextSalt, 64).toString("hex")}`;
      return true;
    });
    if (!result) return res.status(400).json({ error: "Your current password isn't correct." });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.post("/api/auth/forgot-password", authLimiter, async (req, res, next) => {
  try {
    const email = (req.body as { email?: string }).email?.trim().toLowerCase();
    if (!process.env.SMTP_HOST || !process.env.SMTP_FROM) return res.status(503).json({ error: "Password reset email isn't configured yet. Ask your administrator to set up SMTP." });
    const db = await loadDb();
    const user = db.users.find((item) => item.email === email);
    if (!user) return res.json({ message: "If an account exists for that email, a reset link is on its way." });
    const token = randomBytes(32).toString("base64url");
    await updateDb((current) => { current.resets = current.resets.filter((reset) => reset.userId !== user.id); current.resets.push({ userId: user.id, tokenHash: hash(token), expiresAt: Date.now() + 60 * 60 * 1000 }); });
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), secure: process.env.SMTP_SECURE === "true",
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    });
    const origin = configuredFrontendOrigin ?? appOrigin(req);
    await transporter.sendMail({ from: process.env.SMTP_FROM, to: user.email, subject: "Reset your PIXORA password", text: `Reset your password within one hour: ${origin}/?reset=${encodeURIComponent(token)}` });
    res.json({ message: "If an account exists for that email, a reset link is on its way." });
  } catch (error) { next(error); }
});
app.post("/api/auth/reset-password", authLimiter, async (req, res, next) => {
  try {
    const { token, password } = req.body as { token?: string; password?: string };
    if (!token || !password || password.length < 10 || password.length > 128) return res.status(400).json({ error: "The reset link is invalid or your password is too short." });
    const changed = await updateDb((db) => {
      const reset = db.resets.find((item) => item.tokenHash === hash(token) && item.expiresAt > Date.now());
      if (!reset) return false;
      const user = db.users.find((item) => item.id === reset.userId);
      if (!user) return false;
      const salt = randomBytes(16).toString("hex");
      user.passwordHash = `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
      db.resets = db.resets.filter((item) => item !== reset);
      db.sessions = db.sessions.filter((item) => item.userId !== user.id);
      return true;
    });
    if (!changed) return res.status(400).json({ error: "That reset link has expired. Please request a new one." });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.get("/api/photos", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const db = await loadDb();
    const photos = db.photos.filter((photo) => photo.userId === req.user!.id && (req.query.deleted === "true" ? Boolean(photo.deletedAt) : !photo.deletedAt));
    res.json({ photos: photos.map(photoPublic) });
  } catch (error) { next(error); }
});

app.get("/api/public/photos", async (_req, res, next) => {
  try {
    const db = await loadDb();
    const photos = db.photos.filter((photo) => !photo.deletedAt)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
      .map(photoGalleryPublic);
    res.setHeader("Cache-Control", "public, max-age=30");
    res.json({ photos });
  } catch (error) { next(error); }
});

app.post("/api/public/photos", publicUploadLimiter, (req, res, next) => {
  publicUpload.array("photos", 10)(req, res, async (error) => {
    try {
      if (error) return res.status(400).json({ error: error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? "Each photo must be smaller than 50 MB." : error instanceof multer.MulterError && error.code === "LIMIT_FILE_COUNT" ? "Upload up to 10 photos at a time." : error.message });
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.length) return res.status(400).json({ error: "Choose at least one supported image to upload." });
      const db = await loadDb();
      const used = db.photos.filter((photo) => !photo.deletedAt).reduce((total, photo) => total + photo.size, 0);
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (used + total > publicStorageLimit) {
        await Promise.all(files.map((file) => unlink(file.path)));
        return res.status(413).json({ error: "The public gallery has reached its 5 GB storage limit." });
      }
      const invalidFiles: Express.Multer.File[] = [];
      for (const file of files) {
        const content = await readFile(file.path);
        if (!hasValidImageSignature(content, file.mimetype)) {
          invalidFiles.push(file);
          await unlink(file.path);
        }
      }
      const rejected = invalidFiles.map((file) => file.originalname);
      const accepted = files.filter((file) => !invalidFiles.includes(file));
      const tags = typeof req.body.tags === "string" ? req.body.tags.split(",").map((tag: string) => tag.trim()).filter(Boolean).slice(0, 20) : [];
      const photos = accepted.map((file, index): Photo => ({
        id: randomUUID(), userId: "public", filename: path.basename(file.path), originalName: file.originalname,
        title: accepted.length === 1 && typeof req.body.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 160) : path.parse(file.originalname).name.slice(0, 160),
        description: accepted.length === 1 && typeof req.body.description === "string" ? req.body.description.slice(0, 2000) : "",
        tags, size: file.size, mimeType: file.mimetype, uploadedAt: new Date(Date.now() + index).toISOString(), favorite: false, deletedAt: null,
      }));
      if (!photos.length) return res.status(400).json({ error: "No uploaded files could be verified as supported images.", rejected });
      await updateDb((current) => { current.photos.push(...photos); });
      res.status(201).json({ photos: photos.map(photoGalleryPublic), rejected });
    } catch (uploadError) { next(uploadError); }
  });
});

app.get("/api/public/photos/:id/file", async (req, res, next) => {
  try {
    const db = await loadDb();
    const photo = db.photos.find((item) => item.id === routeParam(req.params.id) && !item.deletedAt);
    if (!photo) return res.status(404).json({ error: "Photo not found." });
    const filePath = path.join(uploadDir, photo.userId, photo.filename);
    if (req.query.download === "true") return res.download(filePath, path.basename(photo.originalName), (error) => { if (error && !res.headersSent) next(error); });
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.type(photo.mimeType);
    res.sendFile(filePath, (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});

app.post("/api/photos", requireAuth, (req: AuthedRequest, res, next) => {
  upload.array("photos", 30)(req, res, async (error) => {
    try {
      if (error) return res.status(400).json({ error: error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? "Each photo must be smaller than 50 MB." : error instanceof multer.MulterError && error.code === "LIMIT_FILE_COUNT" ? "Upload up to 30 photos at a time." : error.message });
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.length) return res.status(400).json({ error: "Choose at least one supported image to upload." });
      const db = await loadDb();
      const used = db.photos.filter((photo) => photo.userId === req.user!.id).reduce((total, photo) => total + photo.size, 0);
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (used + total > storageLimit) {
        await Promise.all(files.map((file) => unlink(file.path)));
        return res.status(413).json({ error: "This upload would exceed your 5 GB storage allowance." });
      }
      const invalidFiles: Express.Multer.File[] = [];
      for (const file of files) {
        const content = await readFile(file.path);
        if (!hasValidImageSignature(content, file.mimetype)) {
          invalidFiles.push(file);
          await unlink(file.path);
        }
      }
      const rejected = invalidFiles.map((file) => file.originalname);
      const accepted = files.filter((file) => !invalidFiles.includes(file));
      const tags = typeof req.body.tags === "string" ? req.body.tags.split(",").map((tag: string) => tag.trim()).filter(Boolean).slice(0, 20) : [];
      const photos = accepted.map((file, index): Photo => ({
        id: randomUUID(), userId: req.user!.id, filename: path.basename(file.path), originalName: file.originalname,
        title: accepted.length === 1 && typeof req.body.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 160) : path.parse(file.originalname).name.slice(0, 160),
        description: accepted.length === 1 && typeof req.body.description === "string" ? req.body.description.slice(0, 2000) : "",
        tags, size: file.size, mimeType: file.mimetype, uploadedAt: new Date(Date.now() + index).toISOString(), favorite: false, deletedAt: null,
      }));
      if (!photos.length) return res.status(400).json({ error: "No uploaded files could be verified as supported images.", rejected });
      if (photos.length) await updateDb((current) => { current.photos.push(...photos); });
      res.status(201).json({ photos: photos.map(photoPublic), rejected });
    } catch (uploadError) { next(uploadError); }
  });
});

app.patch("/api/photos/:id", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { title, description, tags, favorite } = req.body as { title?: string; description?: string; tags?: string[]; favorite?: boolean };
    const photo = await updateDb((db) => {
      const item = ownedPhoto(db, req.user!.id, routeParam(req.params.id));
      if (!item) return null;
      if (typeof title === "string") item.title = title.trim().slice(0, 160);
      if (typeof description === "string") item.description = description.slice(0, 2000);
      if (Array.isArray(tags)) item.tags = tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20);
      if (typeof favorite === "boolean") item.favorite = favorite;
      return item;
    });
    if (!photo) return res.status(404).json({ error: "Photo not found." });
    res.json({ photo: photoPublic(photo) });
  } catch (error) { next(error); }
});
app.get("/api/photos/:id/file", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const db = await loadDb();
    const photo = ownedPhoto(db, req.user!.id, routeParam(req.params.id), true);
    if (!photo) return res.status(404).json({ error: "Photo not found." });
    const filePath = path.join(uploadDir, photo.userId, photo.filename);
    if (req.query.download === "true") return res.download(filePath, path.basename(photo.originalName), (error) => { if (error && !res.headersSent) next(error); });
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.type(photo.mimeType);
    res.sendFile(filePath, (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});
app.delete("/api/photos/:id", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const permanently = req.query.permanent === "true";
    const photo = await updateDb((db) => {
      const item = ownedPhoto(db, req.user!.id, routeParam(req.params.id), true);
      if (!item) return null;
      if (permanently) {
        db.photos = db.photos.filter((candidate) => candidate.id !== item.id);
        db.albums.forEach((album) => { album.photoIds = album.photoIds.filter((id) => id !== item.id); if (album.coverId === item.id) album.coverId = album.photoIds[0] ?? null; });
        db.shares = db.shares.filter((share) => share.photoId !== item.id);
        db.users.forEach((user) => { if (user.avatarPhotoId === item.id) user.avatarPhotoId = null; });
      } else {
        item.deletedAt = new Date().toISOString();
        db.users.forEach((user) => { if (user.avatarPhotoId === item.id) user.avatarPhotoId = null; });
      }
      return item;
    });
    if (!photo) return res.status(404).json({ error: "Photo not found." });
    if (permanently) await removePhotoFile(photo);
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.post("/api/photos/:id/restore", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const restored = await updateDb((db) => {
    const photo = ownedPhoto(db, req.user!.id, routeParam(req.params.id), true);
      if (!photo?.deletedAt) return false;
      photo.deletedAt = null;
      return true;
    });
    if (!restored) return res.status(404).json({ error: "Deleted photo not found." });
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.post("/api/photos/:id/share", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { expiresInHours, allowDownload } = req.body as { expiresInHours?: number; allowDownload?: boolean };
    if (expiresInHours !== undefined && (![1, 24, 168, 720].includes(expiresInHours))) return res.status(400).json({ error: "Choose an expiry of 1 hour, 1 day, 7 days, or 30 days." });
    const result = await updateDb((db) => {
      const photo = ownedPhoto(db, req.user!.id, routeParam(req.params.id));
      if (!photo) return null;
      const share: Share = { token: randomBytes(24).toString("base64url"), userId: req.user!.id, photoId: photo.id, expiresAt: expiresInHours ? Date.now() + expiresInHours * 60 * 60 * 1000 : null, allowDownload: allowDownload !== false, createdAt: new Date().toISOString() };
      db.shares.push(share);
      return share;
    });
    if (!result) return res.status(404).json({ error: "Photo not found." });
    res.status(201).json({ share: { ...result, url: `${appOrigin(req)}/share/${result.token}` } });
  } catch (error) { next(error); }
});
app.get("/api/shares", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const db = await loadDb();
    const shares = db.shares.filter((share) => share.userId === req.user!.id).map((share) => {
      const photo = db.photos.find((item) => item.id === share.photoId);
      return { ...share, url: `${appOrigin(req)}/share/${share.token}`, photo: photo ? photoPublic(photo) : null };
    }).filter((share) => share.photo);
    res.json({ shares });
  } catch (error) { next(error); }
});
app.delete("/api/shares/:token", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const removed = await updateDb((db) => {
      const count = db.shares.length;
      db.shares = db.shares.filter((share) => share.token !== req.params.token || share.userId !== req.user!.id);
      return count !== db.shares.length;
    });
    if (!removed) return res.status(404).json({ error: "Share link not found." });
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.get("/share/:token", async (req, res, next) => {
  try {
    const db = await loadDb();
    const share = db.shares.find((item) => item.token === req.params.token && (!item.expiresAt || item.expiresAt > Date.now()));
    const photo = share && db.photos.find((item) => item.id === share.photoId && !item.deletedAt);
    if (!share || !photo) return res.status(404).type("html").send("This photo link has expired or is no longer available.");
    const downloadLink = share.allowDownload ? `<a href="/share/${encodeURIComponent(share.token)}/download">Download photo</a>` : "";
    res.type("html").send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(photo.title)} — PIXORA</title><style>*{box-sizing:border-box}body{margin:0;background:#111312;color:#f5f5f2;font:16px system-ui;display:grid;min-height:100vh;place-items:center}.card{width:min(94vw,1100px);text-align:center}.card img{max-width:100%;max-height:82vh;object-fit:contain;border-radius:20px}h1{font-size:20px;font-weight:500}a{display:inline-block;margin:12px;padding:10px 14px;color:#172010;background:#cbf27a;border-radius:8px;text-decoration:none;font-size:13px;font-weight:600}</style><main class="card"><img src="/share/${encodeURIComponent(share.token)}/image" alt="${escapeHtml(photo.title)}"><h1>${escapeHtml(photo.title)}</h1>${downloadLink}</main></html>`);
  } catch (error) { next(error); }
});
app.get("/share/:token/image", async (req, res, next) => {
  try {
    const db = await loadDb();
    const share = db.shares.find((item) => item.token === req.params.token && (!item.expiresAt || item.expiresAt > Date.now()));
    const photo = share && db.photos.find((item) => item.id === share.photoId && !item.deletedAt);
    if (!share || !photo) return res.status(404).end();
    res.type(photo.mimeType);
    res.setHeader("Cache-Control", "private, max-age=900");
    if (!share.allowDownload) res.setHeader("Content-Disposition", "inline");
    res.sendFile(path.join(uploadDir, photo.userId, photo.filename), (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});
app.get("/share/:token/download", async (req, res, next) => {
  try {
    const db = await loadDb();
    const share = db.shares.find((item) => item.token === routeParam(req.params.token) && item.allowDownload && (!item.expiresAt || item.expiresAt > Date.now()));
    const photo = share && db.photos.find((item) => item.id === share.photoId && !item.deletedAt);
    if (!share || !photo) return res.status(404).end();
    res.download(path.join(uploadDir, photo.userId, photo.filename), path.basename(photo.originalName), (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!); }

app.get("/api/albums", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const db = await loadDb();
    const photos = db.photos.filter((photo) => photo.userId === req.user!.id && !photo.deletedAt);
    res.json({ albums: db.albums.filter((album) => album.userId === req.user!.id).map((album) => ({ ...album, photos: album.photoIds.map((id) => photos.find((photo) => photo.id === id)).filter(Boolean).map((photo) => photoPublic(photo!)), cover: photos.find((photo) => photo.id === album.coverId) ?? null })) });
  } catch (error) { next(error); }
});
app.post("/api/albums", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const name = (req.body as { name?: string }).name?.trim();
    if (!name || name.length > 80) return res.status(400).json({ error: "Album names must be between 1 and 80 characters." });
    const album = await updateDb((db) => {
      const created: Album = { id: randomUUID(), userId: req.user!.id, name, photoIds: [], coverId: null, createdAt: new Date().toISOString(), private: true };
      db.albums.push(created);
      return created;
    });
    res.status(201).json({ album });
  } catch (error) { next(error); }
});
app.patch("/api/albums/:id", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { name, photoId, action, coverId } = req.body as { name?: string; photoId?: string; action?: "add" | "remove"; coverId?: string | null };
    const album = await updateDb((db) => {
      const current = db.albums.find((item) => item.id === req.params.id && item.userId === req.user!.id);
      if (!current) return null;
      if (typeof name === "string" && name.trim()) current.name = name.trim().slice(0, 80);
      if (photoId && action) {
        if (!ownedPhoto(db, req.user!.id, photoId)) return null;
        if (action === "add" && !current.photoIds.includes(photoId)) current.photoIds.push(photoId);
        if (action === "remove") {
          current.photoIds = current.photoIds.filter((id) => id !== photoId);
          if (current.coverId === photoId) current.coverId = current.photoIds[0] ?? null;
        }
      }
      if (coverId !== undefined && (coverId === null || current.photoIds.includes(coverId))) current.coverId = coverId;
      return current;
    });
    if (!album) return res.status(404).json({ error: "Album or photo not found." });
    res.json({ album });
  } catch (error) { next(error); }
});
app.delete("/api/albums/:id", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const removed = await updateDb((db) => {
      const count = db.albums.length;
      db.albums = db.albums.filter((album) => album.id !== req.params.id || album.userId !== req.user!.id);
      return count !== db.albums.length;
    });
    if (!removed) return res.status(404).json({ error: "Album not found." });
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.get("/api/storage", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const db = await loadDb();
    const photos = db.photos.filter((item) => item.userId === req.user!.id);
    res.json({ used: photos.reduce((sum, item) => sum + item.size, 0), limit: storageLimit, photoCount: photos.filter((item) => !item.deletedAt).length, trashCount: photos.filter((item) => item.deletedAt).length });
  } catch (error) { next(error); }
});

if (process.env.NODE_ENV === "production") {
  const clientDir = path.join(rootDir, "dist");
  app.use(express.static(clientDir));
  app.use((_req, res) => res.sendFile(path.join(clientDir, "index.html")));
}
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(error);
  if (res.headersSent) return;
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

await mkdir(uploadDir, { recursive: true, mode: 0o700 });
await stat(dataDir);
await purgeExpiredTrash();
const trashCleanup = setInterval(() => { void purgeExpiredTrash().catch((error) => console.error("Trash cleanup failed:", error)); }, 24 * 60 * 60 * 1000);
trashCleanup.unref();
app.listen(port, () => console.log(`PIXORA server listening on http://localhost:${port}`));
