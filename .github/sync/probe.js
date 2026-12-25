// Only served on loopback by the test runner. The app bundle is unchanged.
(async function () {
  const role =
    location.pathname === "/phone" ? "phone" : location.hash.slice(1);
  const local = window.fetch.bind(window);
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
    await wait(() => $(".enterGuest"));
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
    // Cold simulator startup is separate from edit latency. The four-second
    // delivery threshold in the coordinator begins only after both are live.
    await wait(live, 135000);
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
              document.body.innerText.includes("Test lunch");
      await wait(() => live() && matches() && saved() && !isSet());
      if (source === role && kind === "entry") {
        $(".intro .primary").click();
        await wait(() => $("dialog [name=title]"));
        value("dialog [name=title]", "Test lunch");
        value("dialog [name=value]", "7");
      }
      await report("ready-" + i);
      step = "delivery-" + i;
      if (source === role) {
        if (kind === "lang") button().click();
        else if (kind === "chart") value(".select select", expected);
        else $("dialog .actions .primary").click();
      }
      await wait(isSet, 8000);
      if (!live()) throw Error("socket lost");
      await report("visible-" + i);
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
