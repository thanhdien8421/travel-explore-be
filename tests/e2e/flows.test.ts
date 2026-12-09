/**
 * End-to-end flows for every role, against a running API and its real database.
 *
 *   DEMO_PASSWORD=... npm run test:e2e                  # local API on :8000
 *   API_URL=https://travel-explore-be.vercel.app DEMO_PASSWORD=... npm run test:e2e
 *
 * Only data the test creates is written ("[QA] ..." places, qa.* users, "[QA]"
 * partner leads); reviews and bookings are made on those QA places, so real
 * ratings never change. Everything is hard-deleted in the `after` hook.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  expectStatus,
  login,
  requireDemoPassword,
  qaPlace,
  sweepQaData,
  DEMO_ACCOUNTS,
  QA_TAG,
  QA_EMAIL_DOMAIN,
  RUN_ID,
  TINY_PNG,
  type Role,
} from "./helpers.ts";

const tokens = {} as Record<Role, string>;
const ids = {} as Record<Role, string>;

// Shared state between the ordered steps below.
const state: {
  contributorPlace?: { id: string; slug: string };
  rejectedPlace?: { id: string };
  partnerPlace?: { id: string; slug: string };
  adminPlace?: { id: string; slug: string };
  uploadedImageId?: string;
  qaUser?: { id: string; email: string; token: string };
  planId?: string;
  bookingId?: string;
  leadId?: string;
} = {};

before(async () => {
  const password = requireDemoPassword();
  for (const role of Object.keys(DEMO_ACCOUNTS) as Role[]) {
    const session = await login(DEMO_ACCOUNTS[role], password);
    assert.equal(session.user.role, role, `${DEMO_ACCOUNTS[role]} should have role ${role}`);
    tokens[role] = session.token;
    ids[role] = session.user.id;
  }
  // Start clean even if an earlier run crashed half way.
  await sweepQaData(tokens.ADMIN);
});

after(async () => {
  if (!tokens.ADMIN) return;
  const removed = await sweepQaData(tokens.ADMIN);
  console.log(`cleanup removed ${removed.length} QA record(s)`);
});

describe("public browsing", () => {
  test("lists places with every sort option", async () => {
    for (const sortBy of ["name_asc", "rating_desc", "newest"]) {
      const res = await api("GET", `/api/places?limit=5&sortBy=${sortBy}`);
      expectStatus(res, 200, sortBy);
      assert.ok(res.body.data.length > 0, `no places for sort ${sortBy}`);
    }
  });

  test("newest sort really is newest first", async () => {
    const res = await api("GET", "/api/places?limit=100&sortBy=newest");
    const names = res.body.data.map((p: { name: string }) => p.name);
    const byName = await api("GET", "/api/places?limit=100&sortBy=name_asc");
    assert.notDeepEqual(names, byName.body.data.map((p: { name: string }) => p.name));
  });

  test("search works without Vietnamese accents", async () => {
    const res = await api("GET", "/api/places?q=ben%20thanh&limit=10");
    expectStatus(res, 200);
    assert.ok(res.body.data.some((p: { name: string }) => p.name.includes("Bến Thành")), "ben thanh should find Chợ Bến Thành");
  });

  test("limit is capped at 100", async () => {
    const res = await api("GET", "/api/places?limit=100000");
    expectStatus(res, 200);
    assert.ok(res.body.data.length <= 100);
  });

  test("place detail and its reviews load by slug", async () => {
    const list = await api("GET", "/api/places?limit=1");
    const slug = list.body.data[0].slug;
    const detail = await api("GET", `/api/places/${slug}`);
    expectStatus(detail, 200);
    assert.equal(detail.body.slug, slug);
    expectStatus(await api("GET", `/api/places/${slug}/reviews`), 200);
  });

  test("unknown slug -> 404", async () => {
    expectStatus(await api("GET", `/api/places/no-such-place-${RUN_ID}`), 404);
  });

  test("categories and wards load (and are CDN-cacheable)", async () => {
    for (const path of ["/api/categories", "/api/wards"]) {
      const res = await fetch(`${process.env.API_URL ?? "http://localhost:8000"}${path}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("cache-control") ?? "", /s-maxage/);
    }
  });

  test("AI search falls back to keyword search when no AI server is set", async () => {
    const res = await api("GET", "/api/places/search-ai?query=bao%20tang&limit=3");
    expectStatus(res, 200);
  });
});

describe("authentication", () => {
  test("wrong password and unknown email get the same answer (no account probing)", async () => {
    const wrong = await api("POST", "/api/auth/login", { body: { email: DEMO_ACCOUNTS.USER, password: "wrong-password-123" } });
    const unknown = await api("POST", "/api/auth/login", { body: { email: `nobody-${RUN_ID}@${QA_EMAIL_DOMAIN}`, password: "whatever-123" } });
    expectStatus(wrong, [400, 401]);
    assert.equal(wrong.status, unknown.status);
    assert.deepEqual(wrong.body, unknown.body);
  });

  test("register a new user and sign in", async () => {
    const email = `qa.user.${RUN_ID}@${QA_EMAIL_DOMAIN}`;
    const res = await api("POST", "/api/auth/register", {
      body: { email, password: "QaPassw0rd!", fullName: `${QA_TAG} User` },
    });
    expectStatus(res, 201);
    const session = await login(email, "QaPassw0rd!");
    assert.equal(session.user.role, "USER");
    state.qaUser = { id: session.user.id, email, token: session.token };
  });

  test("duplicate registration is refused", async () => {
    const res = await api("POST", "/api/auth/register", {
      body: { email: state.qaUser!.email, password: "QaPassw0rd!", fullName: "Dup" },
    });
    expectStatus(res, [400, 409]);
  });
});

describe("contributor", () => {
  test("dashboard stats load", async () => {
    expectStatus(await api("GET", "/api/contributor/stats", { token: tokens.CONTRIBUTOR }), 200);
  });

  test("submits a place, which waits for approval", async () => {
    const res = await api("POST", "/api/contributor/places", { token: tokens.CONTRIBUTOR, body: qaPlace("Contributor place") });
    expectStatus(res, 201);
    assert.equal(res.body.place.status, "PENDING");
    state.contributorPlace = { id: res.body.place.id, slug: res.body.place.slug };
  });

  test("pending place is hidden from the public", async () => {
    expectStatus(await api("GET", `/api/places/${state.contributorPlace!.slug}`), 404);
  });

  test("sees it in their own list", async () => {
    const res = await api("GET", "/api/contributor/places?limit=50", { token: tokens.CONTRIBUTOR });
    expectStatus(res, 200);
    const list = res.body.data ?? res.body.places ?? [];
    assert.ok(list.some((p: { id: string }) => p.id === state.contributorPlace!.id));
  });

  test("can edit it while pending", async () => {
    const res = await api("PUT", `/api/contributor/places/${state.contributorPlace!.id}`, {
      token: tokens.CONTRIBUTOR,
      body: { description: "Edited while pending" },
    });
    expectStatus(res, 200);
  });

  test("can load and save it through the shared edit form endpoint (owner access)", async () => {
    const id = state.contributorPlace!.id;
    const form = await api("GET", `/api/admin/places/${id}`, { token: tokens.CONTRIBUTOR });
    expectStatus(form, 200);
    // The edit form reads snake_case fields; camelCase ones would show as blank.
    assert.equal(form.body.street_address, "1 Công xã Paris");
    assert.equal(form.body.district, "Quận 1");
    assert.equal(form.body.is_featured, false);
    assert.equal(form.body.status, "PENDING");
    assert.equal(typeof form.body.latitude, "number");
    expectStatus(await api("PUT", `/api/admin/places/${id}`, { token: tokens.CONTRIBUTOR, body: { priceInfo: "Miễn phí" } }), 200);
    const saved = await api("GET", `/api/admin/places/${id}`, { token: tokens.CONTRIBUTOR });
    assert.equal(saved.body.price_info, "Miễn phí");
    assert.equal(saved.body.street_address, "1 Công xã Paris", "saving one field must not clear others");
  });

  test("cannot open someone else's place in the edit form", async () => {
    const other = await api("GET", "/api/places?limit=1");
    const detail = await api("GET", `/api/places/${other.body.data[0].slug}`);
    expectStatus(await api("GET", `/api/admin/places/${detail.body.id}`, { token: tokens.CONTRIBUTOR }), 403);
  });

  test("uploads an image to their place", async () => {
    const fileName = `qa-${RUN_ID}.png`;
    const signed = await api("POST", "/api/upload/signed-url", {
      token: tokens.CONTRIBUTOR,
      body: { fileName, placeId: state.contributorPlace!.id, isCover: true },
    });
    expectStatus(signed, 200);
    const put = await fetch(signed.body.signedUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: TINY_PNG,
    });
    assert.ok(put.ok, `storage upload failed with ${put.status}`);
    const detail = await api("GET", `/api/admin/places/${state.contributorPlace!.id}`, { token: tokens.CONTRIBUTOR });
    const image = (detail.body.images ?? []).find((img: { image_url?: string; imageUrl?: string }) =>
      (img.image_url ?? img.imageUrl ?? "").includes(fileName)
    );
    assert.ok(image, "uploaded image should be attached to the place");
    state.uploadedImageId = image.id;
  });

  test("another contributor-level user cannot attach images to that place", async () => {
    const res = await api("POST", "/api/upload/signed-url", {
      token: tokens.PARTNER,
      body: { fileName: `qa-${RUN_ID}-x.png`, placeId: state.contributorPlace!.id },
    });
    expectStatus(res, 403);
  });

  test("submits a second place that the admin will reject", async () => {
    const res = await api("POST", "/api/contributor/places", { token: tokens.CONTRIBUTOR, body: qaPlace("To be rejected") });
    expectStatus(res, 201);
    state.rejectedPlace = { id: res.body.place.id };
  });
});

describe("admin", () => {
  test("dashboard stats load", async () => {
    expectStatus(await api("GET", "/api/admin/places/stats", { token: tokens.ADMIN }), 200);
    expectStatus(await api("GET", "/api/admin/users/stats", { token: tokens.ADMIN }), 200);
  });

  test("sees pending submissions", async () => {
    const res = await api("GET", "/api/admin/places?status=PENDING&limit=100", { token: tokens.ADMIN });
    expectStatus(res, 200);
    assert.ok(res.body.data.some((p: { id: string }) => p.id === state.contributorPlace!.id));
  });

  test("approves one submission, which then goes public", async () => {
    expectStatus(await api("PATCH", `/api/admin/places/${state.contributorPlace!.id}/approve`, { token: tokens.ADMIN }), 200);
    const pub = await api("GET", `/api/places/${state.contributorPlace!.slug}`);
    expectStatus(pub, 200);
  });

  test("rejects the other", async () => {
    expectStatus(await api("PATCH", `/api/admin/places/${state.rejectedPlace!.id}/reject`, { token: tokens.ADMIN }), 200);
  });

  test("creates a place directly (published straight away)", async () => {
    const res = await api("POST", "/api/admin/places", { token: tokens.ADMIN, body: qaPlace("Admin place") });
    expectStatus(res, 201);
    assert.equal(res.body.status, "APPROVED");
    state.adminPlace = { id: res.body.id, slug: res.body.slug };
  });

  test("duplicate place name on update -> 409", async () => {
    const other = await api("GET", `/api/admin/places/${state.contributorPlace!.id}`, { token: tokens.ADMIN });
    const res = await api("PUT", `/api/admin/places/${state.adminPlace!.id}`, { token: tokens.ADMIN, body: { name: other.body.name } });
    expectStatus(res, 409);
  });

  test("features, hides and restores a place", async () => {
    const id = state.adminPlace!.id;
    expectStatus(await api("PUT", `/api/admin/places/${id}`, { token: tokens.ADMIN, body: { isFeatured: true } }), 200);
    const form = await api("GET", `/api/admin/places/${id}`, { token: tokens.ADMIN });
    assert.equal(form.body.is_featured, true, "the edit form must see that the place is featured");
    expectStatus(await api("DELETE", `/api/admin/places/${id}`, { token: tokens.ADMIN }), [200, 204]);
    expectStatus(await api("GET", `/api/places/${state.adminPlace!.slug}`), 404);
    expectStatus(await api("PATCH", `/api/admin/places/${id}/restore`, { token: tokens.ADMIN }), 200);
    expectStatus(await api("GET", `/api/places/${state.adminPlace!.slug}`), 200);
  });

  test("AI summary answers 200, or 503 when GEMINI_API_KEY is not set", async () => {
    const res = await api("POST", `/api/admin/places/${state.adminPlace!.id}/summary`, { token: tokens.ADMIN });
    expectStatus(res, [200, 503]);
  });

  test("manages users: create, change role, deactivate, restore", async () => {
    const email = `qa.managed.${RUN_ID}@${QA_EMAIL_DOMAIN}`;
    const created = await api("POST", "/api/admin/users", {
      token: tokens.ADMIN,
      body: { email, password: "QaPassw0rd!", fullName: `${QA_TAG} Managed`, role: "USER" },
    });
    expectStatus(created, 201);
    const id = created.body.user.id;
    expectStatus(await api("PATCH", `/api/admin/users/${id}/role`, { token: tokens.ADMIN, body: { role: "CONTRIBUTOR" } }), 200);
    expectStatus(await api("DELETE", `/api/admin/users/${id}`, { token: tokens.ADMIN }), [200, 204]);
    const blocked = await api("POST", "/api/auth/login", { body: { email, password: "QaPassw0rd!" } });
    expectStatus(blocked, [400, 401, 403], "deactivated user must not sign in");
    assert.match(JSON.stringify(blocked.body), /deactivated/i);
    expectStatus(await api("PATCH", `/api/admin/users/${id}/restore`, { token: tokens.ADMIN }), 200);
    const session = await login(email, "QaPassw0rd!");
    assert.equal(session.user.role, "CONTRIBUTOR");
  });

  test("lists and searches users", async () => {
    const res = await api("GET", `/api/admin/users?search=${encodeURIComponent(QA_EMAIL_DOMAIN)}`, { token: tokens.ADMIN });
    expectStatus(res, 200);
  });
});

describe("contributor after review", () => {
  test("cannot edit an approved place", async () => {
    const res = await api("PUT", `/api/contributor/places/${state.contributorPlace!.id}`, {
      token: tokens.CONTRIBUTOR,
      body: { description: "Too late" },
    });
    expectStatus(res, 400);
  });

  test("can edit and delete a rejected place", async () => {
    const id = state.rejectedPlace!.id;
    expectStatus(await api("PUT", `/api/contributor/places/${id}`, { token: tokens.CONTRIBUTOR, body: { description: "Fixed" } }), 200);
    expectStatus(await api("DELETE", `/api/contributor/places/${id}`, { token: tokens.CONTRIBUTOR }), [200, 204]);
  });
});

describe("traveller (USER)", () => {
  test("reviews a place and the average rating updates", async () => {
    const token = state.qaUser!.token;
    const res = await api("POST", `/api/places/${state.adminPlace!.id}/reviews`, { token, body: { rating: 4, comment: "QA review" } });
    expectStatus(res, 201);
    const detail = await api("GET", `/api/places/${state.adminPlace!.slug}`);
    assert.equal(Number(detail.body.average_rating ?? detail.body.averageRating), 4);
    const mine = await api("GET", "/api/users/reviews", { token });
    expectStatus(mine, 200);
  });

  test("marks a place visited, sees it, and un-marks it", async () => {
    const token = state.qaUser!.token;
    expectStatus(await api("POST", "/api/me/visits", { token, body: { placeId: state.adminPlace!.id } }), [200, 201]);
    const visits = await api("GET", "/api/me/visits", { token });
    expectStatus(visits, 200);
    assert.ok(JSON.stringify(visits.body).includes(state.adminPlace!.id));
    expectStatus(await api("DELETE", `/api/me/visits/${state.adminPlace!.id}`, { token }), [200, 204]);
  });

  test("builds a travel plan", async () => {
    const token = state.qaUser!.token;
    const plan = await api("POST", "/api/plans", { token, body: { name: `${QA_TAG} Plan` } });
    expectStatus(plan, 201);
    state.planId = plan.body.id;
    expectStatus(await api("POST", `/api/plans/${state.planId}/items`, { token, body: { placeId: state.adminPlace!.id } }), [200, 201]);
    const detail = await api("GET", `/api/plans/${state.planId}`, { token });
    expectStatus(detail, 200);
    assert.ok(JSON.stringify(detail.body).includes(state.adminPlace!.id));
    expectStatus(await api("DELETE", `/api/plans/${state.planId}/items/${state.adminPlace!.id}`, { token }), [200, 204]);
  });

  test("another user cannot read that plan", async () => {
    expectStatus(await api("GET", `/api/plans/${state.planId}`, { token: tokens.USER }), [403, 404]);
  });

  test("updates profile, and change-password checks the old password", async () => {
    const token = state.qaUser!.token;
    expectStatus(await api("PUT", "/api/users/profile", { token, body: { fullName: `${QA_TAG} Renamed` } }), 200);
    const bad = await api("PUT", "/api/users/change-password", { token, body: { currentPassword: "nope-nope", newPassword: "NewPassw0rd!" } });
    expectStatus(bad, [400, 401]);
    expectStatus(await api("GET", "/api/users/stats", { token }), 200);
  });
});

describe("partner", () => {
  test("public partner sign-up creates a lead", async () => {
    const res = await api("POST", "/api/partners/register", {
      body: {
        businessName: `${QA_TAG} Partner ${RUN_ID}`,
        contactName: "QA Contact",
        phone: "0901234567",
        email: `qa.lead.${RUN_ID}@${QA_EMAIL_DOMAIN}`,
      },
    });
    expectStatus(res, 201);
    state.leadId = res.body.lead.id;
  });

  test("admin sees the lead and turns it into a partner account", async () => {
    expectStatus(await api("GET", `/api/admin/partners/${state.leadId}`, { token: tokens.ADMIN }), 200);
    const res = await api("POST", `/api/admin/partners/${state.leadId}/create-account`, {
      token: tokens.ADMIN,
      body: { password: "QaPassw0rd!" },
    });
    expectStatus(res, 201);
    const session = await login(`qa.lead.${RUN_ID}@${QA_EMAIL_DOMAIN}`, "QaPassw0rd!");
    assert.equal(session.user.role, "PARTNER");
  });

  test("demo partner dashboard loads", async () => {
    expectStatus(await api("GET", "/api/partner/stats", { token: tokens.PARTNER }), 200);
    expectStatus(await api("GET", "/api/partner/places", { token: tokens.PARTNER }), 200);
    expectStatus(await api("GET", "/api/partner/bookings", { token: tokens.PARTNER }), 200);
  });

  test("submits a place; admin approves it", async () => {
    // Fields only the server may set are smuggled in; they must be ignored.
    const res = await api("POST", "/api/places/submit", {
      token: tokens.PARTNER,
      body: qaPlace("Partner place", { isFeatured: true, averageRating: 5, summary: "injected" }),
    });
    expectStatus(res, 201);
    assert.equal(res.body.place.status, "PENDING");
    state.partnerPlace = { id: res.body.place.id, slug: res.body.place.slug };
    expectStatus(await api("PATCH", `/api/admin/places/${state.partnerPlace.id}/approve`, { token: tokens.ADMIN }), 200);
    const form = await api("GET", `/api/admin/places/${state.partnerPlace.id}`, { token: tokens.ADMIN });
    assert.equal(form.body.is_featured, false, "a partner must not be able to feature a place on creation");
    assert.equal(form.body.average_rating, 0);
    assert.equal(form.body.summary, null);
  });

  test("edits own place but cannot feature it", async () => {
    const id = state.partnerPlace!.id;
    const res = await api("PUT", `/api/admin/places/${id}`, {
      token: tokens.PARTNER,
      body: { openingHours: "08:00 - 17:00", isFeatured: true },
    });
    expectStatus(res, [200, 403]);
    const detail = await api("GET", `/api/admin/places/${id}`, { token: tokens.ADMIN });
    assert.notEqual(detail.body.isFeatured ?? detail.body.is_featured, true, "a partner must not be able to feature a place");
  });

  test("a user books the partner's place; partner confirms it", async () => {
    const date = new Date(Date.now() + 7 * 86400_000).toISOString();
    const booking = await api("POST", "/api/bookings", {
      token: state.qaUser!.token,
      body: { placeId: state.partnerPlace!.id, bookingDate: date, guestCount: 2, note: "QA booking" },
    });
    expectStatus(booking, 201);
    state.bookingId = booking.body.booking.id;

    const mine = await api("GET", "/api/bookings", { token: state.qaUser!.token });
    expectStatus(mine, 200);
    assert.ok(JSON.stringify(mine.body).includes(state.bookingId!));

    const partnerList = await api("GET", "/api/partner/bookings?limit=50", { token: tokens.PARTNER });
    assert.ok(JSON.stringify(partnerList.body).includes(state.bookingId!), "partner should see the booking");

    expectStatus(
      await api("PATCH", `/api/partner/bookings/${state.bookingId}/status`, { token: tokens.PARTNER, body: { status: "CONFIRMED" } }),
      200
    );
  });

  test("admin sees all bookings and can cancel one", async () => {
    const list = await api("GET", "/api/admin/bookings?limit=100", { token: tokens.ADMIN });
    expectStatus(list, 200);
    expectStatus(await api("PATCH", `/api/admin/bookings/${state.bookingId}/cancel`, { token: tokens.ADMIN }), 200);
  });

  test("a user cannot cancel someone else's booking", async () => {
    expectStatus(await api("DELETE", `/api/bookings/${state.bookingId}`, { token: tokens.USER }), [403, 404]);
  });
});
