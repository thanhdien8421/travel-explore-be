/**
 * Helpers for the end-to-end flow tests. They talk to a RUNNING API over HTTP:
 *
 *   API_URL        default http://localhost:8000 (start it with `npm run dev`)
 *   DEMO_PASSWORD  password of the demo accounts created by `npm run demo:accounts`
 *
 * Everything the tests create is named with the QA_TAG prefix (or a qa.* email)
 * and is removed again by `sweepQaData`, which also cleans up after crashed runs.
 */
import assert from "node:assert/strict";

export const API_URL = (process.env.API_URL ?? "http://localhost:8000").replace(/\/+$/, "");
export const QA_TAG = "[QA]";
export const QA_EMAIL_DOMAIN = "qa.travelexplore.test";
export const RUN_ID = Date.now().toString(36);

export const DEMO_ACCOUNTS = {
  ADMIN: "admin@travelexplore.com",
  PARTNER: "partner@travelexplore.com",
  CONTRIBUTOR: "contributor@travelexplore.com",
  USER: "user@travelexplore.com",
} as const;
export type Role = keyof typeof DEMO_ACCOUNTS;

export type ApiResult<T = any> = { status: number; ok: boolean; body: T };

export async function api<T = any>(
  method: string,
  path: string,
  options: { token?: string | undefined; body?: unknown } = {}
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(API_URL + path, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : null,
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // keep raw text
  }
  return { status: res.status, ok: res.ok, body: body as T };
}

/** Assert the status, printing the response body when it does not match. */
export function expectStatus(result: ApiResult, expected: number | number[], label = "") {
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(result.status),
    `${label} expected HTTP ${allowed.join("/")} but got ${result.status}: ${JSON.stringify(result.body).slice(0, 400)}`
  );
}

export async function login(email: string, password: string): Promise<{ token: string; user: { id: string; role: string } }> {
  const res = await api("POST", "/api/auth/login", { body: { email, password } });
  expectStatus(res, 200, `login ${email}`);
  return res.body;
}

export function requireDemoPassword(): string {
  const password = process.env.DEMO_PASSWORD;
  if (!password) {
    throw new Error("Set DEMO_PASSWORD (the password used with `npm run demo:accounts`) to run the e2e tests.");
  }
  return password;
}

/** Minimal valid place payload; the name carries the QA tag so the sweep finds it. */
export function qaPlace(label: string, extra: Record<string, unknown> = {}) {
  return {
    name: `${QA_TAG} ${label} ${RUN_ID}`,
    description: "Created by the automated e2e test. Safe to delete.",
    ward: "Bến Nghé",
    district: "Quận 1",
    streetAddress: "1 Công xã Paris",
    latitude: 10.7798,
    longitude: 106.6990,
    ...extra,
  };
}

/** A 1x1 transparent PNG, enough to exercise the storage upload. */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

/**
 * Hard-delete every QA place, QA user and QA partner lead.
 * Cascades remove their reviews, visits, plan items, bookings and image rows.
 */
export async function sweepQaData(adminToken: string): Promise<string[]> {
  const removed: string[] = [];

  const places = await api("GET", `/api/admin/places?search=${encodeURIComponent(QA_TAG)}&limit=100`, {
    token: adminToken,
  });
  for (const place of (places.body?.data ?? []) as Array<{ id: string; name: string; images?: Array<{ id: string }> }>) {
    if (!place.name.startsWith(QA_TAG)) continue;
    // Remove uploaded files from storage first (the row cascade would orphan them).
    const detail = await api("GET", `/api/admin/places/${place.id}`, { token: adminToken });
    for (const image of (detail.body?.images ?? []) as Array<{ id: string }>) {
      await api("DELETE", `/api/upload/image/${image.id}`, { token: adminToken });
    }
    const res = await api("DELETE", `/api/admin/places/${place.id}?permanent=true`, { token: adminToken });
    if (res.ok) removed.push(`place ${place.name}`);
  }

  const leads = await api("GET", "/api/admin/partners?limit=100", { token: adminToken });
  const leadList = (leads.body?.data ?? leads.body?.leads ?? []) as Array<{ id: string; businessName: string; email: string }>;
  for (const lead of leadList) {
    if (!lead.businessName?.startsWith(QA_TAG)) continue;
    const res = await api("DELETE", `/api/admin/partners/${lead.id}`, { token: adminToken });
    if (res.ok) removed.push(`lead ${lead.businessName}`);
  }

  for (const search of [QA_EMAIL_DOMAIN, "qa.writeflow."]) {
    const users = await api("GET", `/api/admin/users?search=${encodeURIComponent(search)}&limit=100`, { token: adminToken });
    const userList = (users.body?.data ?? users.body?.users ?? []) as Array<{ id: string; email: string }>;
    for (const user of userList) {
      if (!user.email.includes(search)) continue;
      const res = await api("DELETE", `/api/admin/users/${user.id}?permanent=true`, { token: adminToken });
      if (res.ok) removed.push(`user ${user.email}`);
    }
  }
  return removed;
}
