// Launch two clean browsers against this checkout. Only encrypted WebSocket
// traffic reaches Nivo's live relay. The storage and login namespace die with this process.
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, appendFileSync, existsSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";

const ios = process.argv.includes("--simulator");
const base = "http://127.0.0.1:4173/";
const probe = readFileSync(new URL("./probe.js", import.meta.url), "utf8");
const html = readFileSync(process.argv[2] || "dist/index.html", "utf8");
const app = html.replace("<head>", '<head><script src="/probe.js"></script>');
assert.ok(app !== html && !html.includes("/probe.js"));
const rounds = [
  ["phone", "lang", "fr"],
  ["desktop", "lang", "en"],
  ["desktop", "lang", "fr"],
  ["phone", "lang", "en"],
  ["phone", "chart", "categories"],
  ["desktop", "chart", "week"],
  ["phone", "entry", "€73.00"],
  ["desktop", "entry", "€69.00"],
  ["desktop", "lang", "fr"],
  ["phone", "lang", "en"],
  ["phone", "lang", "fr"],
  ["desktop", "lang", "en"],
  ["desktop", "chart", "categories"],
  ["phone", "chart", "week"],
];
const creds = { user: "trial-" + randomUUID(), pass: randomUUID(), rounds };
const spaces = new Map(),
  exposed = new Set();
const waiting = new Map(),
  results = [];
const finish = Promise.withResolvers();
const summary = process.env.GITHUB_STEP_SUMMARY;
const log = (msg) => {
  console.log(msg);
  if (summary) appendFileSync(summary, msg + "\n\n");
};
const fail = (msg) => finish.resolve(msg);
let hold,
  started,
  count = 0;
const unlock = () => {
  hold?.resolve();
  hold = null;
};
const watchdog = setTimeout(
  () => fail("Browser check timed out"),
  ios ? 855000 : 150000,
);
const desktopLaunched = Promise.withResolvers();
let booted = false;
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const reply = (obj = {}, code = 200, contentType = "application/json") => {
    res.writeHead(code, { "Content-Type": contentType });
    res.end(contentType === "application/json" ? JSON.stringify(obj) : obj);
  };
  if (
    req.headers.host !== "127.0.0.1:4173" ||
    (req.headers.origin && req.headers.origin !== base.slice(0, -1))
  )
    return reply({}, 403);
  const u = req.url;
  if (ios && u === "/standby") {
    desktopLaunched.resolve();
    return reply(
      `<!doctype html><meta charset="utf-8"><title>Simulator boot</title>
      <script>async function ready() {
        if (await (await fetch("/booted")).json()) location.replace("/#desktop");
        else setTimeout(ready,1000)
      }ready()</script>`,
      200,
      "text/html; charset=utf-8",
    );
  }
  if (ios && u === "/booted") return reply(booted);
  if (u === "/" || u === "/phone") {
    log(u === "/phone" ? "Simulator requested Nivo" : "Loading Nivo");
    return reply(app, 200, "text/html; charset=utf-8");
  }
  if (u === "/probe.js") return reply(probe, 200, "text/javascript");
  if (!u.startsWith("/event/") && !u.startsWith("/store/"))
    return reply({}, 404);
  try {
    let raw = "";
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : {};
    if (u.startsWith("/store/")) {
      if (hold) await hold.promise;
      if (res.destroyed) return;
      const path = u.slice(7),
        parts = path.split("/");
      const op = ["list", "claim", "visibility"].includes(parts[0])
        ? parts.shift()
        : "";
      const ns = parts.shift(),
        key = parts.join("/");
      if (op === "claim") {
        if (spaces.has(ns)) return reply({}, 401);
        const token = randomBytes(32).toString("hex");
        spaces.set(ns, { token, rows: new Map() });
        return reply({ namespace: ns, key: token }, 201);
      }
      const space = spaces.get(ns);
      if (!space) return reply({}, 404);
      if (
        space.token !== req.headers["x-mantle-key"] &&
        !(req.method === "GET" && exposed.has(path))
      )
        return reply({}, 401);
      if (op === "visibility") {
        exposed.add(ns + "/" + key);
        return reply();
      }
      if (op === "list")
        return reply({
          entries: [...space.rows.keys()].map((path) => ({ path })),
        });
      if (req.method === "POST") {
        space.rows.set(key, body);
        return reply();
      }
      if (req.method === "DELETE") {
        space.rows.delete(key);
        return reply();
      }
      return space.rows.has(key) ? reply(space.rows.get(key)) : reply({}, 404);
    }
    const [, , role, event] = u.split("/");
    if (!["desktop", "phone"].includes(role) || req.method !== "POST")
      return reply({}, 403);
    if (event === "failure") {
      const step = /^[a-z0-9-]{1,28}$/.test(body.step) ? body.step : "unknown";
      fail(
        role + " failed during " + step + (body.alert ? " (app alert)" : ""),
      );
      return reply();
    }
    if (event === "start") {
      if (
        (role === "phone" && !body.safari) ||
        (role === "desktop" && !body.chrome)
      )
        fail("Wrong test browser");
      log(role + " started");
      if (role === "phone") await first.promise;
      return reply(creds);
    }
    if (event === "saved") {
      log(role + " opened the saved dashboard");
      if (role === "desktop") {
        first.resolve();
        await second.promise;
      } else second.resolve();
      return reply();
    }
    if (event === "done") {
      reply();
      if (++count === 2) finish.resolve("");
      return;
    }
    if (!/^(ready|visible)-[0-9]+$/.test(event)) return reply({}, 400);
    if (!waiting.has(event)) {
      waiting.set(event, { role, reply, body });
      return;
    }
    const other = waiting.get(event);
    assert.notEqual(other.role, role);
    waiting.delete(event);
    if (event.startsWith("ready-")) {
      // Hold every storage read/write until BOTH screens render the new value.
      hold = Promise.withResolvers();
      started = performance.now();
    } else {
      const elapsed = Math.round(performance.now() - started);
      unlock();
      const [source, kind, v] = rounds[results.length];
      const [sender, receiver] =
        role === source ? [body, other.body] : [other.body, body];
      assert.equal(receiver.action, null);
      const times = [sender.action, sender.visible, receiver.visible];
      assert.ok(times.every(Number.isSafeInteger));
      const ms = Math.max(sender.visible, receiver.visible) - sender.action;
      assert.ok(
        Math.min(sender.visible, receiver.visible) >= sender.action &&
          ms <= elapsed + 10,
        "Inconsistent test clocks",
      );
      results.push(ms);
      const stamp = sender.action;
      const split = [
        "sender frame " + (sender.visible - stamp),
        "receiver frame " + (receiver.visible - stamp),
        "sent " + (sender.sent >= stamp ? sender.sent - stamp : "pending"),
        "received " +
          (receiver.received >= stamp ? receiver.received - stamp : "unknown"),
      ].join(", ");
      log(
        source +
          " → " +
          (source === "phone" ? "desktop" : "phone") +
          " · " +
          kind +
          " " +
          v +
          " · " +
          ms +
          " ms · " +
          split +
          " · including test coordination " +
          elapsed +
          " ms",
      );
    }
    other.reply();
    reply();
  } catch (e) {
    if (!req.aborted && !res.destroyed) {
      fail("Test server error");
      reply({}, 500);
    }
  }
});
const first = Promise.withResolvers();
const second = Promise.withResolvers();
const children = [];
try {
  server.listen(4173, "127.0.0.1");
  await once(server, "listening");
  log(
    ios
      ? "## iPhone Simulator Safari and macOS Chrome"
      : "## Mobile WebKit and desktop Chrome",
  );
  if (ios) {
    const chrome =
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    assert.ok(existsSync(chrome));
    const simctl = async (...args) => {
      const task = spawn("xcrun", ["simctl", ...args], { stdio: "inherit" });
      const [code] = await once(task, "exit");
      if (code !== 0) throw new Error("Simulator command failed");
    };
    // Let Chrome create its temporary profile before OS provisioning.
    // Load Nivo in both browsers only after boot. No rehearsal edits.
    const child = spawn(
      chrome,
      [
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-background-networking",
        "--disable-background-timer-throttling",
        "--user-data-dir=" + mkdtempSync(join(tmpdir(), "nivo-")),
        base + "standby",
      ],
      { stdio: "ignore" },
    );
    children.push(() => child.kill());
    child.once("exit", () => fail("Chrome stopped"));
    const startSafari = async () => {
      await desktopLaunched.promise;
      log("Temporary Chrome profile ready");
      await simctl("bootstatus", process.env.NIVO_UDID, "-b");
      await new Promise((resolve) => setTimeout(resolve, 30000));
      booted = true;
      await first.promise;
      await simctl("openurl", process.env.NIVO_UDID, base + "phone");
      log("Safari launch requested");
    };
    void startSafari().catch(() => fail("Could not launch Safari"));
  } else {
    const { chromium, webkit, devices } = await import("playwright-core");
    for (const [role, engine] of [
      ["desktop", chromium],
      ["phone", webkit],
    ]) {
      const b = await engine.launch({
        headless: true,
        ...(role === "desktop" ? { channel: "chrome" } : {}),
      });
      children.push(() => b.close());
      const p = await b.newPage({
        locale: "en-GB",
        ...(role === "phone" ? devices["iPhone 13"] : {}),
        serviceWorkers: "block",
      });
      p.on("pageerror", (e) => console.error(e.message.slice(0, 120)));
      p.on("websocket", (ws) =>
        ws.on("socketerror", () => console.warn("socket interrupted")),
      );
      if (process.env.NIVO_DEBUG)
        p.on("console", (m) => console.log(role, m.text().slice(0, 140)));
      await p.goto(base + "#" + role);
      if (role === "desktop")
        await Promise.race([first.promise, finish.promise]);
    }
  }
  const problem = await finish.promise;
  if (problem) throw new Error(problem);
  assert.equal(results.length, rounds.length);
  log(
    "Delivered all " +
      results.length +
      " changes with storage paused. English and the weekly chart restored. Both cloud saves completed in the isolated store.",
  );
  const sorted = results.toSorted((a, b) => a - b);
  const misses = results.filter((n) => n >= 1000).length;
  log(
    "Under 1 second: " +
      (results.length - misses) +
      "/" +
      results.length +
      ". First edit " +
      results[0] +
      " ms, median " +
      (sorted[Math.floor((sorted.length - 1) / 2)] +
        sorted[Math.floor(sorted.length / 2)]) /
        2 +
      " ms, slowest " +
      sorted.at(-1) +
      " ms.",
  );
  assert.equal(
    misses,
    0,
    "Every foreground edit must arrive in less than one second",
  );
} finally {
  unlock();
  clearTimeout(watchdog);
  server.close();
  server.closeAllConnections();
  await Promise.all(children.map((fn) => fn()));
}
