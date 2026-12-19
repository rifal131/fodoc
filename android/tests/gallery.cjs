// Regression tests for the production browser and Android bundles. All data is synthetic.
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const output = path.join(root, "android/build/gallery-tests");
const photos = Array.from({ length: 24 }, (_, i) => ({
  id: "p" + i, event_id: "e" + i % 4,
  event_name: ["Wisuda", "Seminar kampus", "Fakultas Ilmu Komputer", "Pekan kreasi"][i % 4],
  url: "/api/files/p" + i, similarity: 0.95,
}));
const samples = ["umb-hero.jpg", "team-vikry.jpg", "umb-card.jpg", "team-rifal.jpg", "team-harari.png"];
const user = { name: "Dian", id: "user1", role: "mahasiswa" };
const newGate = () => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  return { wait, release };
};

async function run(browser, android) {
  const name = android ? "android" : "web";
  const productionApi = fs.readFileSync(path.join(root, "frontend/.env.production"), "utf8")
    .match(/^REACT_APP_BACKEND_URL=(\S+)/m)[1].replace(/\/+$/, "");
  const origin = android ? "https://appassets.androidplatform.net" : "https://fodoc.example";
  const bundle = path.join(root, android ? "android/app/build/generated/assetsForApp" : "frontend/build");
  const page = await browser.newPage({ viewport: android ? { width: 390, height: 820 } : { width: 1360, height: 870 },
    isMobile: android, hasTouch: android });
  const test = (id) => page.getByTestId(id);
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  const zoom = async () => Number(await test("photo-stage").getAttribute("data-zoom"));
  const shot = async (label) => {
    console.log(name, "checking", label);
    await page.waitForFunction(() => [...document.images].every(img => {
      const r = img.getBoundingClientRect();
      return !r.width || r.top >= innerHeight || r.left >= innerWidth || r.bottom <= 0 || r.right <= 0 || img.complete;
    }));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].filter(img => img.complete && img.getBoundingClientRect().top < innerHeight)
        .map(img => img.decode().catch(() => {})));
    });
    await page.screenshot({ path: path.join(output, name + "-" + label + ".png"), animations: "disabled" });
  };
  const errors = [];
  page.on("pageerror", e => { console.error(e.message); errors.push(e.message); });
  page.setDefaultTimeout(12000);
  const original = newGate(), metadata = newGate();
  let requestedOriginal = false;
  let breakOriginal = true;
  const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true" };
  await page.addInitScript(() => { localStorage.setItem("fodoc_token", "test-only"); });
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = url.pathname;
    if (url.origin === origin) {
      return route.fulfill({ path: req.isNavigationRequest() ? bundle + "/index.html" : bundle + key });
    }
    if (!key.startsWith("/api/")) return route.abort();
    if (url.origin !== productionApi) {
      errors.push("Unexpected API origin: " + url.origin);
      return route.abort();
    }
    if (key.startsWith("/api/files/p")) {
      if (!url.searchParams.has("w") && key === "/api/files/p10") { requestedOriginal = true; await original.wait; }
      if (!url.searchParams.has("w") && key === "/api/files/p2" && breakOriginal) return route.abort();
      const index = Number(key.split("/p").pop());
      return route.fulfill({ headers, path: bundle + "/images/" + samples[index % samples.length] });
    }
    if (key.startsWith("/api/photos/")) {
      await metadata.wait;
      const item = photos.find(p => p.id === key.split("/").pop());
      if (item.id === "p2") return route.fulfill({ headers, json: { ...item, original_filename: "Kampus.jpg",
        image_width: 765, image_height: 1024, status: "done", condition: "Normal", face_count: 0,
        faces: [], matches: [] } });
      return route.fulfill({ headers, json: { ...item, original_filename: "Kampus.jpg", face_count: 1,
        image_width: 1024, image_height: 572, status: "done", condition: "Normal",
        faces: [{face_id:"a",box:[230,95,500,420],is_me:true}],
        matches: [{face_id:"a",user_id:"user1",name:"Dian",similarity:0.95,status:"COCOK"}] } });
    }
    const data = {
      "/api/auth/me": user, "/api/me/gallery": photos, "/api/me/notifications": [],
      "/api/enrollment/status": { enrolled: true }, "/api/verification/queue": [],
    };
    return route.fulfill({ headers, json: data[key] || { ok: true } });
  });

  await page.goto(origin + "/gallery", { waitUntil: "domcontentloaded" });
  await test("gallery-grid").waitFor();
  await shot("gallery");
  assert(await page.evaluate(async () => (await Promise.all(
    ["400 16px 'Plus Jakarta Sans'", "400 16px 'IBM Plex Mono'", "400 16px 'Newsreader'"].map(f => document.fonts.load(f))
  )).every(fonts => fonts.length > 0)));
  await button("Album").click();
  await shot("albums");
  await page.locator(".fg-album").first().click();
  assert.equal(await test("gallery-count").innerText(), "6 foto");
  await button("Semua foto").click();
  const tile = test("gallery-photo-p10");
  await tile.evaluate(el => el.scrollIntoView({block:"center"}));
  await tile.locator("img").evaluate(img => img.decode());
  const before = await page.evaluate(() => scrollY);
  assert(before > 0);
  await tile.click();
  await test("photo-preview").evaluate(img => img.decode());
  assert(await test("photo-preview").isVisible());
  assert.equal(await test("photo-viewer").evaluate(el => el.getBoundingClientRect().top), 0);
  assert.equal(await button("Detail foto").getAttribute("aria-expanded"), "false");
  assert(requestedOriginal, "Original image request blocked by metadata");
  console.log(name, "thumbnail visible with both requests still pending");
  metadata.release();
  await button("Tampilkan kotak wajah").waitFor();
  assert(await test("photo-preview").isVisible());
  original.release();
  await test("photo-preview").waitFor({ state: "detached" });
  await shot("photo");
  await button("Tampilkan kotak wajah").click();
  await test("face-box-a").waitFor();
  await button("Sembunyikan kotak wajah").click();
  await button("Perkecil foto").click();
  assert((await zoom()) < 1);
  await button("Kembalikan ukuran foto").click();
  await button("Perbesar foto").click();
  assert((await zoom()) > 1);
  await button("Kembalikan ukuran foto").click();
  const stage = test("photo-stage");
  if (android) {
    const client = await page.context().newCDPSession(page);
    const touch = (type, points) => client.send("Input.dispatchTouchEvent", {
      type, touchPoints: points.map((x, id) => ({ x, y: 350, id })) });
    await touch("touchStart", [140, 240]);
    await touch("touchMove", [60, 320]);
    await touch("touchEnd", []);
    await page.waitForFunction(() => document.querySelector(".pv-stage").dataset.zoom > 2);
    await button("Kembalikan ukuran foto").click();
  } else {
    await stage.hover();
    await page.mouse.wheel(0, -240);
    await page.waitForFunction(() => document.querySelector(".pv-stage").dataset.zoom > 1);
    await page.keyboard.press("0");
  }
  await stage.dblclick();
  assert.equal(await zoom(), 2.5);
  const box = await stage.boundingBox();
  await page.mouse.move(box.width / 2, box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.width / 2 + 65, box.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.notEqual(await page.locator(".pv-transform").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m41), 0);
  await button("Kembalikan ukuran foto").click();
  await button("Detail foto").click();
  await test("not-my-photo-button").waitFor();
  await shot("detail");
  await button("Tutup detail").click();
  await button("Tambah ke favorit").click();
  if (android) await page.evaluate(() => window.dispatchEvent(new Event("fodoc-back", {cancelable:true})));
  else await page.keyboard.press("Escape");
  await test("photo-viewer").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => scrollY), before, "Gallery scroll position changed");
  await button("Favorit").click();
  assert.equal(await test("gallery-count").innerText(), "1 foto");
  await page.reload();
  await test("gallery-grid").waitFor();
  await button("Favorit").click();
  assert.equal(await test("gallery-count").innerText(), "1 foto");
  await page.goto(origin + "/dashboard");
  await page.locator('a[href="/gallery?photoId=p0"]').first().click();
  await test("photo-original").waitFor();
  await test("photo-viewer-close").click();
  await test("gallery-grid").waitFor();
  await test("gallery-photo-p2").click();
  await button("Coba lagi").waitFor();
  assert(await test("photo-preview").isVisible());
  breakOriginal = false;
  await button("Coba lagi").click();
  await test("photo-original").waitFor();
  await test("photo-preview").waitFor({ state: "detached" });
  await button("Perbesar foto").click();
  await button("Perbesar foto").click();
  await shot("portrait");
  await button("Detail foto").click();
  await shot("portrait-detail");
  await test("photo-viewer-close").click();
  await page.setViewportSize({width: 320, height: 650});
  await test("gallery-photo-p0").click();
  await button("Tampilkan kotak wajah").waitFor();
  await button("Detail foto").click();
  for (const control of await page.locator(".pv-viewer button:visible").all()) {
    const bounds = await control.boundingBox();
    assert(bounds.x >= 0 && bounds.x + bounds.width <= 320, "Control exceeds phone width");
  }
  await test("photo-viewer-close").click();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log(name, "OK zoom, pan, album, favorites, detail, scroll, direct link, retry and 320px layout");
  await page.close();
}

(async () => {
  fs.mkdirSync(output, { recursive:true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await run(browser, true);
    await run(browser, false);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
