/**
 * Small leveled logger + HTTP request logging, with no extra dependencies.
 *
 * Environment variables:
 *   LOG_LEVEL     debug | info | warn | error        (default: debug locally, info in production)
 *   LOG_REQUESTS  true | false                        (default: true locally, false in production,
 *                                                      where Vercel already logs every request)
 *   LOG_SQL       true -> log every Prisma query with its duration (local debugging only)
 *   LOG_FILE      path -> also append each entry as one JSON line, e.g. logs/dev.log
 *   LOG_FORMAT    pretty | json                       (console format, default: pretty)
 */
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Request, RequestHandler } from "express";

type Level = "debug" | "info" | "warn" | "error";
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const isProduction = process.env.NODE_ENV === "production";

function envFlag(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  return value === "1" || value.toLowerCase() === "true";
}

function minLevel(): number {
  const configured = (process.env.LOG_LEVEL ?? "").toLowerCase() as Level;
  return LEVELS[configured] ?? (isProduction ? LEVELS.info : LEVELS.debug);
}

const COLORS: Record<Level, string> = {
  debug: "\x1b[90m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
};
const RESET = "\x1b[0m";

let fileReady: Promise<void> | null = null;
function writeToFile(entry: Record<string, unknown>) {
  const file = process.env.LOG_FILE;
  if (!file) return;
  fileReady ??= mkdir(dirname(file), { recursive: true }).then(() => undefined);
  fileReady
    .then(() => appendFile(file, JSON.stringify(entry) + "\n"))
    .catch(() => {
      // Never let logging break a request (e.g. read-only filesystem on Vercel).
    });
}

function serializeError(err: unknown) {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return err;
}

function log(level: Level, message: string, meta?: Record<string, unknown>) {
  if (LEVELS[level] < minLevel()) return;

  const entry: Record<string, unknown> = {
    time: new Date().toISOString(),
    level,
    message,
    ...(meta ?? {}),
  };
  if (meta && "err" in meta) entry.err = serializeError(meta.err);

  const consoleFn = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (process.env.LOG_FORMAT === "json" || isProduction) {
    consoleFn(JSON.stringify(entry));
  } else {
    const time = (entry.time as string).slice(11, 23);
    const { err, ...rest } = meta ?? {};
    const extras = Object.keys(rest).length ? " " + JSON.stringify(rest) : "";
    consoleFn(`${COLORS[level]}${time} ${level.toUpperCase().padEnd(5)}${RESET} ${message}${extras}`);
    if (err) consoleFn(err instanceof Error ? err.stack : err);
  }
  writeToFile(entry);
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>) => log("debug", message, meta),
  info: (message: string, meta?: Record<string, unknown>) => log("info", message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => log("warn", message, meta),
  error: (message: string, meta?: Record<string, unknown>) => log("error", message, meta),
};

/** Request id, also echoed back in the X-Request-Id response header. */
export function getRequestId(req: Request): string | undefined {
  return (req as Request & { requestId?: string }).requestId;
}

/**
 * Logs one line per request when it finishes:
 *   14:02:11.532 INFO  GET /api/places?limit=12 200 84ms {"user":"ADMIN:1a2b3c4d","id":"…"}
 * Request bodies are never logged (they may contain passwords).
 */
export const requestLogger: RequestHandler = (req, res, next) => {
  const requestId = (req.headers["x-request-id"] as string | undefined) || randomUUID().slice(0, 8);
  (req as Request & { requestId?: string }).requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  if (!envFlag("LOG_REQUESTS", !isProduction)) return next();

  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const user = (req as Request & { user?: { id: string; role: string } }).user;
    const level: Level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
    log(level, `${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(0)}ms`, {
      id: requestId,
      ...(user ? { user: `${user.role}:${user.id.slice(0, 8)}` } : {}),
    });
  });
  next();
};

/** True when Prisma query logging was requested (LOG_SQL=true). */
export const sqlLoggingEnabled = () => envFlag("LOG_SQL", false);
