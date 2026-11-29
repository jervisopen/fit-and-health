/**
 * The review page at /admin: most-requested foods, shared foods waiting for approval, and the
 * approved community list. Plain HTML and JS; user text is only ever set with textContent.
 */
export const ADMIN_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>fit&amp;health · Food review</title>
<style>
  :root { --bg:#f7f6f3; --card:#fff; --ink:#1c1917; --muted:#6e6862; --line:#e7e5e4; --brand:#2f6f4f; --soft:#e2f3ea; --warn:#b45309; --warn-soft:#fef3c7; --bad:#b91c1c; }
  @media (prefers-color-scheme: dark) { :root { --bg:#121513; --card:#1a1e1b; --ink:#f1f0ee; --muted:#a8a29e; --line:#2c312d; --brand:#6cc28f; --soft:#183326; --warn:#fbbf24; --warn-soft:#3a2d12; --bad:#f87171; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 880px; margin: 0 auto; padding: 24px 16px 60px; }
  h1 { font-size: 24px; margin: 0 0 4px; } .muted { color: var(--muted); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:18px; padding:16px; margin-top:12px; }
  .tabs { display:flex; gap:8px; margin:18px 0 6px; flex-wrap:wrap; }
  .tab { border:0; border-radius:999px; padding:8px 14px; background:var(--card); color:var(--ink); font-weight:600; cursor:pointer; border:1px solid var(--line); }
  .tab[aria-selected=true] { background:var(--brand); color:#fff; border-color:var(--brand); }
  .badge { display:inline-block; min-width:22px; padding:0 7px; border-radius:999px; background:var(--soft); color:var(--brand); font-size:12px; font-weight:700; margin-left:6px; text-align:center; }
  .tab[aria-selected=true] .badge { background:rgba(255,255,255,.25); color:#fff; }
  table { width:100%; border-collapse:collapse; } td, th { padding:10px 8px; border-bottom:1px solid var(--line); text-align:left; vertical-align:middle; }
  th { font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); }
  .num { font-variant-numeric: tabular-nums; text-align:right; }
  button.b { border:0; border-radius:999px; padding:7px 13px; font-weight:600; cursor:pointer; background:var(--line); color:var(--ink); }
  button.primary { background:var(--brand); color:#fff; } button.danger { color:var(--bad); background:transparent; border:1px solid var(--line); }
  .chip { border-radius:999px; padding:2px 9px; font-size:12px; font-weight:600; background:var(--line); }
  .chip.open { background:var(--soft); color:var(--brand); } .chip.pending { background:var(--warn-soft); color:var(--warn); }
  .grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap:8px; margin-top:10px; }
  label { display:block; font-size:12px; color:var(--muted); }
  input, select { width:100%; padding:8px 10px; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--ink); font:inherit; }
  .warn { background:var(--warn-soft); color:var(--warn); border-radius:12px; padding:8px 12px; margin-top:10px; font-size:14px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:12px; }
  .err { color:var(--bad); margin-top:10px; } .empty { color:var(--muted); padding:18px 4px; }
  .per100 { font-size:13px; color:var(--muted); margin-top:6px; }
  .tablewrap { overflow-x:auto; } label span { display:block; margin-bottom:3px; }
  @media (max-width: 560px) { .hide-sm { display:none; } td, th { padding:10px 5px; } }
</style>
</head>
<body>
<main>
  <h1>Food review</h1>
  <p class="muted">Foods people asked for, and foods they shared. Approved foods reach every fit&amp;health app within a few hours.</p>
  <div id="login" class="card">
    <label for="pw">Password (the ADMIN_TOKEN secret)</label>
    <div class="row"><input id="pw" type="password" autocomplete="current-password" style="max-width:360px"><button class="b primary" id="go">Open</button></div>
    <div id="loginErr" class="err" hidden></div>
  </div>
  <div id="app" hidden>
    <div class="tabs" role="tablist"></div>
    <div id="panel"></div>
  </div>
</main>
<script>
(() => {
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
    }
    for (const c of kids.flat()) if (c != null) n.append(c);
    return n;
  };
  const when = (ms) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  let token = sessionStorage.getItem("fh-admin") || "";
  let data = null, tab = "requests";

  async function api(method, path, body) {
    const res = await fetch(path, { method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Error " + res.status);
    return res.status === 204 ? null : res.json();
  }
  async function load() {
    try {
      data = await api("GET", "/v1/admin/overview");
      sessionStorage.setItem("fh-admin", token);
      $("#login").hidden = true; $("#app").hidden = false; render();
    } catch (e) {
      $("#login").hidden = false; $("#app").hidden = true;
      if (token) { const m = $("#loginErr"); m.hidden = false; m.textContent = e.message; }
    }
  }
  $("#go").onclick = () => { token = $("#pw").value.trim(); load(); };
  $("#pw").onkeydown = (e) => { if (e.key === "Enter") $("#go").click(); };

  function render() {
    const pending = data.submissions.filter((s) => s.status === "pending").length;
    const open = data.requests.filter((r) => r.status === "open").length;
    const tabs = [["requests", "Requested foods", open], ["submissions", "Shared foods", pending], ["community", "Approved", data.community.length]];
    $(".tabs").replaceChildren(...tabs.map(([k, label, n]) => el("button", { class: "tab", role: "tab", "aria-selected": String(tab === k), onclick: () => { tab = k; render(); } }, label, el("span", { class: "badge", text: String(n) }))));
    $("#panel").replaceChildren(tab === "requests" ? requests() : tab === "submissions" ? submissions() : community());
  }

  const act = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); await load(); } catch (err) { alert(err.message); b.disabled = false; } };

  function requests() {
    if (!data.requests.length) return el("div", { class: "card empty", text: "No requests yet. They appear when people tap “Request it” in search." });
    return el("div", { class: "card tablewrap" }, el("table", {},
      el("thead", {}, el("tr", {}, el("th", { text: "Food" }), el("th", { class: "num", text: "People" }), el("th", { class: "hide-sm", text: "Last asked" }), el("th", { text: "Status" }), el("th"))),
      el("tbody", {}, data.requests.map((r) => el("tr", {},
        el("td", {}, el("b", { text: r.term })),
        el("td", { class: "num", text: String(r.voters) }),
        el("td", { class: "muted hide-sm", text: when(r.lastAt) }),
        el("td", {}, el("span", { class: "chip " + r.status, text: r.status })),
        el("td", {}, el("div", { class: "row", style: "margin:0;justify-content:flex-end" },
          r.status !== "added" ? el("button", { class: "b", text: "Added", onclick: act(() => api("POST", "/v1/admin/requests", { key: r.key, status: "added" })) }) : null,
          r.status !== "dismissed" ? el("button", { class: "b danger", text: "Dismiss", onclick: act(() => api("POST", "/v1/admin/requests", { key: r.key, status: "dismissed" })) }) : null,
          r.status !== "open" ? el("button", { class: "b", text: "Reopen", onclick: act(() => api("POST", "/v1/admin/requests", { key: r.key, status: "open" })) }) : null,
        )),
      ))),
    ));
  }

  const NUT = [["energy_kcal", "kcal"], ["protein_g", "Protein g"], ["carbs_g", "Carbs g"], ["fat_g", "Fat g"], ["fibre_g", "Fibre g"], ["sugar_g", "Sugar g"], ["sodium_mg", "Sodium mg"]];
  const SRC = { label: "Packet label", recipe: "Own recipe", website: "Website or book", other: "Something else" };

  function submissions() {
    if (!data.submissions.length) return el("div", { class: "card empty", text: "Nothing shared yet. Foods appear here when people tap “Share with everyone” on one of their foods." });
    return el("div", {}, data.submissions.map((s) => {
      const f = s.food;
      const field = (key, label, value, type = "text") => el("label", {}, el("span", { text: label }), el("input", { "data-k": key, type, value: value ?? "", step: "any" }));
      const form = el("div", { class: "grid" },
        field("name", "Name", f.name), field("brand", "Brand", f.brand || ""), field("servingName", "Serving", f.servingName),
        field("servingWeightG", "Serving grams", f.servingWeightG, "number"),
        ...NUT.map(([k, label]) => field("n:" + k, label + " / serving", f.perServing[k] ?? "", "number")));
      const read = () => {
        const out = { ...f, perServing: {} };
        form.querySelectorAll("input").forEach((i) => {
          const k = i.dataset.k, v = i.value.trim();
          if (k.startsWith("n:")) { if (v !== "") out.perServing[k.slice(2)] = Number(v); }
          else out[k] = k === "servingWeightG" ? Number(v) : v;
        });
        return out;
      };
      const k100 = f.perServing.energy_kcal != null ? Math.round(f.perServing.energy_kcal * 100 / f.servingWeightG) : null;
      return el("div", { class: "card" },
        el("div", { class: "row", style: "margin:0;justify-content:space-between" },
          el("div", {}, el("b", { text: f.name }), f.brand ? el("span", { class: "muted", text: " · " + f.brand }) : null, f.isVeg === true ? el("span", { class: "muted", text: " · veg" }) : f.isVeg === false ? el("span", { class: "muted", text: " · non-veg" }) : null),
          el("span", { class: "chip " + s.status, text: s.status })),
        el("div", { class: "muted", text: "Values from: " + (SRC[f.source] || f.source) + (f.sourceNote ? " — " + f.sourceNote : "") + " · shared " + when(s.createdAt) }),
        k100 != null ? el("div", { class: "per100", text: "Per 100 g: " + k100 + " kcal · P " + Math.round(f.perServing.protein_g * 1000 / f.servingWeightG) / 10 + " g · C " + Math.round(f.perServing.carbs_g * 1000 / f.servingWeightG) / 10 + " g · F " + Math.round(f.perServing.fat_g * 1000 / f.servingWeightG) / 10 + " g" }) : null,
        ...s.warnings.map((w) => el("div", { class: "warn", text: w })),
        s.status === "pending" ? form : null,
        s.status === "pending" ? el("div", { class: "row" },
          el("button", { class: "b primary", text: "Approve", onclick: act(() => api("POST", "/v1/admin/submissions/" + encodeURIComponent(s.id), { action: "approve", food: read() })) }),
          el("button", { class: "b danger", text: "Reject", onclick: act(() => api("POST", "/v1/admin/submissions/" + encodeURIComponent(s.id), { action: "reject", note: prompt("Reason (optional, only you see it)") || null })) }),
          el("span", { class: "muted", text: "Edit any value before approving." })) : null,
      );
    }));
  }

  function community() {
    if (!data.community.length) return el("div", { class: "card empty", text: "No approved foods yet." });
    return el("div", { class: "card tablewrap" }, el("table", {},
      el("thead", {}, el("tr", {}, el("th", { text: "Food" }), el("th", { text: "Serving" }), el("th", { class: "num", text: "kcal / 100 g" }), el("th", { text: "Added" }), el("th"))),
      el("tbody", {}, data.community.map((c) => el("tr", {},
        el("td", {}, el("b", { text: c.name }), c.brand ? el("span", { class: "muted", text: " · " + c.brand }) : null),
        el("td", { text: "1 " + c.servingName + " · " + c.servingWeightG + " g" }),
        el("td", { class: "num", text: String(c.per100g.energy_kcal ?? "–") }),
        el("td", { class: "muted", text: when(c.addedAt) }),
        el("td", {}, el("button", { class: "b danger", text: "Remove", onclick: act(async () => { if (confirm("Remove " + c.name + " from everyone's app?")) await api("DELETE", "/v1/admin/community/" + encodeURIComponent(c.id)); }) })),
      ))),
    ));
  }

  if (token) load();
})();
</script>
</body>
</html>`;
