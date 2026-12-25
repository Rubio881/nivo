// Only served on loopback by the test runner. The app bundle is unchanged.
(async function () {
  const role =
    location.pathname === "/phone" ? "phone" : location.hash.slice(1);
  const local = window.fetch.bind(window);
  // Loopback test only. Record time boundaries, never the frame contents.
  let sent = 0,
    received = 0;
  const NativeSocket = window.WebSocket;
  window.WebSocket = class TimedSocket extends NativeSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (e) => {
        if (typeof e.data === "string" && e.data.length > 40)
          received = Date.now();
      });
    }
    send(data) {
      if (typeof data === "string" && data.length > 40) sent = Date.now();
      return super.send(data);
    }
  };
  const endpoint = "https://mantledb.sh/v2/";
  window.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith(endpoint))
      return local("/store/" + url.slice(endpoint.length), init);
    if (new URL(url, location.href).origin !== location.origin)
      throw Error("Unexpected service");
    return local(input, init);
  };
  const $ = (sel) => document.querySelector(sel);
  const wait = async (test, limit = 26000) => {
    const deadline = performance.now() + limit;
    while (!test()) {
      if (performance.now() > deadline) throw Error("timeout");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const value = (sel, next) => {
    const el = $(sel);
    const kind =
      el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(el, next);
    el.dispatchEvent(
      new Event(kind === HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  };
  const submit = () => $(".access form button[type=submit]").click();
  let step = "start";
  async function report(name, payload = {}) {
    const response = await local("/event/" + role + "/" + name, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) throw Error("test stopped");
    return await response.json();
  }
  window.addEventListener("error", (event) => {
    if (event.error) void report("failure", { step: "browser-error" });
  });
  const button = () =>
    [...document.querySelectorAll("button")].find((b) =>
      /^(EN|FR)$/.test(b.textContent.trim()),
    );
  const saved = () => $(".syncStatus.matched");
  const live = () => $(".liveSync");
  try {
    const maker = role === "desktop";
    const { user, pass, rounds } = await report("start", {
      safari:
        /iPhone/.test(navigator.userAgent) &&
        /Version\/.+ Safari\//.test(navigator.userAgent),
      chrome: /Chrome\//.test(navigator.userAgent),
    });
    step = "welcome";
    await wait(() => $(".enterGuest"), 90000);
    if (button()?.textContent.trim() === "EN") button().click();
    $(
      maker
        ? ".accessActions .primary"
        : ".accessActions button.btn:not(.primary)",
    ).click();
    step = "sign-in";
    await wait(() => $("[name=login]"));
    if (maker) $("[name=synced]").click();
    value("[name=login]", user);
    value(maker ? "[name=password]" : "[name=current]", pass);
    if (maker) value("[name=repeat]", pass);
    await wait(() => !$(".access form button[type=submit]").disabled);
    submit();
    if (maker) {
      step = "setup";
      await wait(() => $(".codeBox"));
      $(".accessActions .primary").click();
      await wait(() => $("[name=budget]"));
      value("[name=budget]", "80");
      submit();
    }
    step = "first-save";
    await wait(() => $(".intro") && saved());
    await report("saved");
    step = "live-connection";
    // Both browsers run on the same host. Observe before releasing the
    // barrier, so even an edit that beats the receiver's HTTP reply is timed.
    await wait(live, 135000);
    await document.fonts.ready;
    // The dashboard may have been idle while the second OS booted.
    // Require painted foreground screens before the first user action.
    // No budget edits, rehearsal sends or timing filters during startup.
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    if (document.hidden) throw Error("not in foreground");
    const chart = () => $(".select select");
    const matches = () =>
      $(
        '.syncStatus[aria-description^="All live"], .syncStatus[aria-description^="Tous les"]',
      );
    for (const [i, [source, kind, expected]] of rounds.entries()) {
      step = "prepare-" + i;
      const isSet = () =>
        kind === "lang"
          ? document.documentElement.lang === expected &&
            button()?.textContent.trim() === (expected === "fr" ? "EN" : "FR")
          : kind === "chart"
            ? chart().value === expected
            : $(".big").innerText.trim() === expected &&
              document.body.innerText.includes(
                source === "phone" ? "Test lunch" : "Test train",
              );
      await wait(() => live() && matches() && saved() && !isSet());
      if (source === role && kind === "entry") {
        $(".intro .primary").click();
        await wait(() => $("dialog [name=title]"));
        value(
          "dialog [name=title]",
          role === "phone" ? "Test lunch" : "Test train",
        );
        value("dialog [name=value]", role === "phone" ? "7" : "4");
      }
      let action = null;
      const observed = new Promise((resolve) => {
        const watch = new MutationObserver(check);
        let requested = false;
        function check() {
          if (requested || !isSet()) return;
          requested = true;
          requestAnimationFrame(() => {
            requested = false;
            if (!isSet()) return;
            watch.disconnect();
            resolve(Date.now());
          });
        }
        watch.observe(document.documentElement, {
          attributes: true,
          childList: true,
          characterData: true,
          subtree: true,
        });
      });
      sent = received = 0;
      await report("ready-" + i);
      step = "delivery-" + i;
      if (source === role) {
        action = Date.now();
        if (kind === "lang") button().click();
        else if (kind === "chart") value(".select select", expected);
        else $("dialog .actions .primary").click();
      }
      const visible = await Promise.race([
        observed,
        new Promise((resolve) => setTimeout(() => resolve(null), 12000)),
      ]);
      if (!visible || !live() || document.hidden)
        throw Error("no foreground delivery");
      await report("visible-" + i, { action, visible, sent, received });
    }
    step = "final-save";
    await wait(
      () =>
        saved() &&
        live() &&
        matches() &&
        document.documentElement.lang === "en" &&
        chart().value === "week",
    );
    await report("done");
  } catch {
    // No browser contents, profile identifiers or credentials in logs, even on failure.
    await report("failure", { step, alert: !!$("[role=alert]") }).catch(
      () => {},
    );
  }
})();
