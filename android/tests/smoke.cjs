// Run after :app:assembleDebug or :app:assembleRelease.
// Test the exact bundled UI, routing all HTTP requests to in-memory fixtures.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const output = path.resolve(__dirname, "../build/screens");
const web = path.resolve(__dirname, "../app/build/generated/assetsForApp");
const origin = "https://appassets.androidplatform.net";
const event = { name: "Seminar Teknologi", id: "e1", location: "Auditorium", created_by: "test", photo_count: 2 };
const photos = ["umb-hero.jpg", "umb-card.jpg"].map((name, i) => ({
  url: "/api/files/" + name, stored_filename: name, original_filename: name, id: "p" + i,
  event_name: event.name, event_id: event.id, similarity: 0.93, status: "done",
}));
const errors = [];
const calls = [];
let user;

async function intercept(route) {
  const request = route.request();
  const url = new URL(request.url());
  const key = url.pathname;
  if (url.origin === origin) {
    const file = web + key;
    return route.fulfill({ path: request.isNavigationRequest() ? web + "/index.html" : file });
  }
  if (!key.startsWith("/api/")) return route.abort();
  const headers = { "Access-Control-Allow-Origin": origin };
  calls.push(request.method() + " " + key);
  if (key.startsWith("/api/files/")) return route.fulfill({ path: web + "/images/" + path.basename(key), headers });
  if (key === "/api/auth/login" || key === "/api/auth/register") {
    const body = request.postDataJSON();
    user = { id: "test", name: "Dian Pratama", role: body.role || body.email.split("@")[0], email: body.email, nim: "123456789" };
    return route.fulfill({ json: { user, access_token: "test-only" }, headers });
  }
  const data = {
    "/api/auth/me": user,
    "/api/enrollment/status": { enrolled: true },
    "/api/me/gallery": photos,
    "/api/me/notifications": [{ id: "n1", photo_id: "p0", message: "Ada foto baru dari Seminar Teknologi." }],
    "/api/verification/queue": [{ face_id: "f", photo_id: "p0", min_side: 280, sharpness: 140, score: 0.7, event_name: event.name }],
    "/api/photos/p0": photos[0],
    "/api/events": [event],
    "/api/events/e1": event,
    "/api/events/e1/photos": request.method() === "GET" ? photos : { count: 1 },
    "/api/upload/rules": { min_resolusi_foto_px: 100 },
    "/api/admin/stats": { users_total: 20, mahasiswa: 12, panitia: 3, non_mahasiswa: 4, enrolled_students: 12, matches_total: 9 },
    "/api/admin/settings": {},
    "/api/admin/users": [user],
    "/api/admin/pddikti": [],
    "/api/admin/panitia/pending": [],
    "/api/admin/feedback-summary": { per_event: [] },
  };
  return route.fulfill({ json: data[key] ?? { ok: true }, headers });
}

async function run(browser) {
  fs.mkdirSync(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, isMobile: true, hasTouch: true });
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });
  page.setDefaultTimeout(10000);
  await page.route("**/*", intercept);
  await page.addInitScript(() => {
    window.FodocFiles = { postMessage: (json) => { window.exported = JSON.parse(json); } };
  });
  const test = (name) => page.getByTestId(name);
  const tab = (href) => page.locator('.fd-tabs a[href="' + href + '"]').click();
  const back = () => page.evaluate(() => window.dispatchEvent(new Event("fodoc-back", { cancelable: true })));
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => Promise.all([...document.images].filter(img => img.getBoundingClientRect().top < innerHeight).map(img => img.decode().catch(() => {}))));
    await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
    assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false, name);
    console.log("OK " + name);
  };
  const login = async (role) => {
    await test("hero-cta-login").click();
    await test("login-email-input").fill(role + "@example.test");
    await test("login-password-input").fill("fixture");
    await test("login-submit-button").click();
    await page.locator(".fd-tabs").waitFor();
  };
  const logout = async () => {
    await tab("/account");
    await test("logout-button").click();
    await page.locator(".fd-tabs").waitFor({state:"hidden"});

    await test("hero-cta-login").waitFor();
  };
  await page.goto(origin);
  await test("hero-cta-login").waitFor();
  await shot("welcome");
  for (const [width, height] of [[320, 568], [360, 720], [412, 800]]) {
    await page.setViewportSize({ width, height });
    await shot("welcome-" + width);
  }
  await page.setViewportSize({ width: 390, height: 820 });
  await test("hero-cta-login").click();
  await shot("login");
  await test("login-forgot-password-link").click();
  await test("forgot-email-input").waitFor();
  await shot("forgot");
  await back();
  await test("login-email-input").waitFor();
  await page.locator('a[href="/register"]').click();
  await shot("register");
  await test("register-role-non-mahasiswa").click();
  await test("register-kategori-select").waitFor();
  await shot("non-mahasiswa");
  await page.locator(".fd-roles button").last().click();
  await shot("panitia-form");
  await page.locator(".fd-roles button").first().click();
  await test("register-name-input").fill("Dian Pratama");
  await test("register-nim-input").fill("123456789");
  await test("register-password-input").fill("fixture");
  await test("register-submit-button").click();
  await test("register-otp-input").fill("123456");
  await test("register-verify-otp-button").click();
  await test("manual-snap-button").waitFor();
  await shot("camera");
  await test("enroll-mode-upload").click();
  await shot("enroll");
  for (const [index, angle] of ["front", "left", "right"].entries()) {
    const filename = ["umb-card.jpg", "umb-hero.jpg", "fodoc-logo.png"][index];
    await test("upload-input-" + angle).setInputFiles(web + "/images/" + filename);
  }
  await test("upload-submit-button").click();
  await page.locator(".fd-previews").waitFor();
  assert(calls.includes("POST /api/auth/enroll-face"));
  await page.reload();
  await page.locator(".fd-previews").waitFor();
  await shot("dashboard");
  await tab("/gallery");
  await test("gallery-grid").waitFor();
  await shot("gallery");
  await test("gallery-photo-p0").click();
  await test("photo-original").waitFor();
  await page.getByRole("button", { name: "Perbesar foto" }).click();
  assert.equal(await test("photo-stage").getAttribute("data-zoom"), "1.250");
  await page.getByRole("button", { name: "Perkecil foto" }).click();
  assert.equal(await test("photo-stage").getAttribute("data-zoom"), "1.000");
  await page.getByRole("button", { name: "Detail foto" }).click();
  await test("not-my-photo-button").waitFor();
  await page.getByRole("button", { name: "Tutup detail" }).click();
  await page.getByText("Unduh Asli").click();
  assert.equal(await page.evaluate(() => window.exported.name), "umb-hero.jpg");
  await shot("viewer");
  await back();
  await test("photo-viewer").waitFor({ state: "hidden" });
  await tab("/verification");
  await test("confirm-face-f").waitFor();
  await shot("verification");
  await test("confirm-face-f").click();
  await test("confirm-face-f").waitFor({ state: "hidden" });
  await test("notifications-bell").click();
  await test("notification-item-n1").waitFor();
  await shot("notifications");
  await back();
  await tab("/account");
  await shot("account");
  await logout();
  await login("non_mahasiswa");
  await page.locator(".fd-previews").waitFor();
  await logout();
  await login("panitia");
  await page.locator(".fd-row").first().waitFor();
  await page.reload();
  await page.locator(".fd-row").first().waitFor();
  await shot("organizer");
  await tab("/events");
  await test("toggle-create-event").click();
  await test("event-name-input").fill("Acara uji");
  await test("submit-create-event").click();
  await test("create-event-form").waitFor({ state: "hidden" });
  await test("event-card-e1").click();
  await test("bulk-upload-input").waitFor({ state: "attached" });
  await shot("event");
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/events/e1/photos") && r.request().method() === "POST"),
    test("bulk-upload-input").setInputFiles(web + "/images/umb-hero.jpg"),
  ]);
  assert(calls.includes("POST /api/events/e1/photos"));
  await back();
  await logout();
  await login("admin");
  await test("admin-panel").waitFor();
  await page.reload();
  await test("admin-panel").waitFor();
  await shot("admin");
  await page.locator(".fd-filters button").last().click();
  await shot("users");
  await logout();
  assert.deepEqual(errors, []);
  console.log("All four roles passed using simulated responses.");
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  try { await run(browser); } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
