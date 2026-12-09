/**
 * Fast API tests that never touch the database: auth, role guards, input
 * validation, CORS, logging headers and the docs. Run with `npm test`.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { startTestServer, tokenFor, TEST_FRONTEND_ORIGIN } from "../helpers/test-server.ts";

let baseUrl = "";
let close: () => Promise<void>;

before(async () => {
  ({ baseUrl, close } = await startTestServer());
});
after(async () => {
  await close();
});

const call = (path: string, init: RequestInit & { token?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("Authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("Content-Type", "application/json");
  return fetch(baseUrl + path, { ...init, headers });
};

describe("basics", () => {
  test("GET /health answers without a database", async () => {
    const res = await call("/health");
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, "success");
  });

  test("unknown routes return a JSON 404", async () => {
    const res = await call("/api/does-not-exist");
    assert.equal(res.status, 404);
    assert.equal((await res.json()).message, "Route not found");
  });

  test("every response carries an X-Request-Id for log correlation", async () => {
    const res = await call("/health");
    assert.match(res.headers.get("x-request-id") ?? "", /^[0-9a-f-]{8,}$/);
    const echoed = await call("/health", { headers: { "X-Request-Id": "trace-me" } });
    assert.equal(echoed.headers.get("x-request-id"), "trace-me");
  });

  test("Swagger docs are served and list the restored routes", async () => {
    const res = await call("/api-docs/");
    assert.equal(res.status, 200);
    const { openapiSpec } = await import("../../src/config/openapi.generated.ts");
    const paths = Object.keys((openapiSpec as { paths: Record<string, unknown> }).paths);
    for (const p of ["/api/plans", "/api/bookings", "/api/partners/register", "/api/geocode/search"]) {
      assert.ok(paths.includes(p), `missing ${p} in the OpenAPI spec`);
    }
  });
});

describe("authentication", () => {
  const protectedRoutes: Array<[string, string]> = [
    ["GET", "/api/me/visits"],
    ["GET", "/api/plans"],
    ["GET", "/api/bookings"],
    ["GET", "/api/users/stats"],
    ["POST", "/api/places/submit"],
    ["POST", "/api/upload/signed-url"],
    ["GET", "/api/admin/places"],
    ["GET", "/api/geocode/search?q=x"],
  ];

  for (const [method, path] of protectedRoutes) {
    test(`${method} ${path} without a token -> 401`, async () => {
      const res = await call(path, { method });
      assert.equal(res.status, 401);
    });
  }

  test("a token signed with another secret -> 401", async () => {
    const forged = jwt.sign({ id: "x", role: "ADMIN" }, "not-the-secret");
    const res = await call("/api/admin/places", { token: forged });
    assert.equal(res.status, 401);
  });

  test("an expired token -> 401", async () => {
    const expired = jwt.sign({ id: "x", role: "ADMIN", exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!);
    const res = await call("/api/admin/places", { token: expired });
    assert.equal(res.status, 401);
  });
});

describe("role guards", () => {
  const cases: Array<[string, string, "ADMIN" | "PARTNER" | "CONTRIBUTOR" | "USER"]> = [
    ["GET", "/api/admin/places", "USER"],
    ["GET", "/api/admin/places/stats", "PARTNER"],
    ["GET", "/api/admin/users", "CONTRIBUTOR"],
    ["GET", "/api/admin/bookings", "PARTNER"],
    ["GET", "/api/admin/partners", "USER"],
    ["DELETE", "/api/admin/places/any-id", "PARTNER"],
    ["PATCH", "/api/admin/places/any-id/approve", "CONTRIBUTOR"],
    ["GET", "/api/partner/stats", "USER"],
    ["GET", "/api/partner/bookings", "CONTRIBUTOR"],
    ["GET", "/api/contributor/stats", "PARTNER"],
    ["POST", "/api/contributor/places", "USER"],
  ];
  for (const [method, path, role] of cases) {
    test(`${role} on ${method} ${path} -> 403`, async () => {
      const res = await call(path, { method, token: tokenFor(role) });
      assert.equal(res.status, 403);
    });
  }
});

describe("input validation (rejected before any query)", () => {
  for (const rating of [0, 6, 4.5, "five", null]) {
    test(`review rating ${JSON.stringify(rating)} -> 400`, async () => {
      const res = await call("/api/places/some-place/reviews", {
        method: "POST",
        token: tokenFor("USER"),
        body: JSON.stringify({ rating, comment: "x" }),
      });
      assert.equal(res.status, 400);
    });
  }

  test("review comment over 2000 characters -> 400", async () => {
    const res = await call("/api/places/some-place/reviews", {
      method: "POST",
      token: tokenFor("USER"),
      body: JSON.stringify({ rating: 5, comment: "a".repeat(2001) }),
    });
    assert.equal(res.status, 400);
  });

  test("geocode search without a query -> 400", async () => {
    const res = await call("/api/geocode/search?q=", { token: tokenFor("CONTRIBUTOR") });
    assert.equal(res.status, 400);
  });

  test("geocode reverse with impossible coordinates -> 400", async () => {
    const res = await call("/api/geocode/reverse?lat=200&lon=abc", { token: tokenFor("CONTRIBUTOR") });
    assert.equal(res.status, 400);
  });

  test("upload signed-url rejects path traversal in the file name", async () => {
    const res = await call("/api/upload/signed-url", {
      method: "POST",
      token: tokenFor("CONTRIBUTOR"),
      body: JSON.stringify({ fileName: "../../etc/passwd.jpg" }),
    });
    assert.equal(res.status, 400);
  });

  test("partner booking status must be CONFIRMED or CANCELLED", async () => {
    const res = await call("/api/partner/bookings/any-id/status", {
      method: "PATCH",
      token: tokenFor("PARTNER"),
      body: JSON.stringify({ status: "MAYBE" }),
    });
    assert.equal(res.status, 400);
  });
});

describe("CORS", () => {
  test("preflight from the configured frontend is allowed", async () => {
    const res = await call("/api/places", {
      method: "OPTIONS",
      headers: { Origin: TEST_FRONTEND_ORIGIN, "Access-Control-Request-Method": "GET" },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), TEST_FRONTEND_ORIGIN);
  });

  test("preflight from localhost:3000 is allowed outside production", async () => {
    const res = await call("/api/places", {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:3000", "Access-Control-Request-Method": "GET" },
    });
    assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:3000");
  });

  test("an unknown origin gets no CORS allow header", async () => {
    const res = await call("/api/places", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.net", "Access-Control-Request-Method": "GET" },
    });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });
});
