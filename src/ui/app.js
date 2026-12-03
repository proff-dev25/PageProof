/* PageProof SPA — vanilla JS, no build step, no CDNs. */
(() => {
  const api = (p) =>
    fetch(p + (p.includes("?") ? "&" : "?") + "XTransformPort=" + window.XT_PORT).then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  const apiPost = (p, body) =>
    fetch(p + (p.includes("?") ? "&" : "?") + "XTransformPort=" + window.XT_PORT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });

  const state = { configs: null, invariants: [], fixture: null, report: null, runLoaded: false, docsLoaded: false, running: false, targetMode: "demo", history: null };

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const banner = $("#error-banner");
  const showBanner = () => banner.classList.remove("hidden");
  const hideBanner = () => banner.classList.add("hidden");

  // ------------------------------------------------------------ tabs ----
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });

  function activateTab(name) {
    document.querySelectorAll(".tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === name);
      b.setAttribute("aria-selected", b.dataset.tab === name ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === "tab-" + name);
    });
    if (name === "run") loadRunTab();
    if (name === "results") loadResultsTab();
    if (name === "docs") loadDocsTab();
    if (name === "creator") { /* __creator_tab_support__ static pane */ }
  }

  const skeletons = (n) => Array.from({ length: n }, () => '<div class="skeleton"></div>').join("");

  // ------------------------------------------------------------ run tab ----
  async function loadRunTab() {
    const panel = $("#tab-run");
    if (state.runLoaded && state.configs) return renderRunTab();
    panel.innerHTML = skeletons(2);
    try {
      const [cfg, fixture] = await Promise.all([api("/api/configs"), api("/api/fixture/status")]);
      state.configs = cfg.configs[0] ?? null;
      state.invariants = cfg.invariants ?? [];
      state.fixture = fixture;
      hideBanner();
      state.runLoaded = true;
      renderRunTab();
    } catch {
      showBanner();
      panel.innerHTML = '<div class="empty-note">Could not load target config.</div>';
    }
  }

  function customTargetFormHtml(target, running, fixture, chips) {
    const isCustom = state.targetMode === "custom";
    return `
      <div class="card">
        <h2>Target API <span class="hint">prove any paginated API — same engine as the CLI</span></h2>
        <div style="display:flex;gap:8px;margin-bottom:12px">
          <button class="btn small ${!isCustom ? "primary" : ""}" id="mode-demo" type="button">Demo fixture</button>
          <button class="btn small ${isCustom ? "primary" : ""}" id="mode-custom" type="button">Custom API</button>
        </div>
        <div id="demo-target-block" class="${isCustom ? "hidden" : ""}">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <span class="inv-name" style="font-size:15px">${esc(target.name)}</span>
            <span class="mono muted">${esc(target.baseUrl)}</span>
            <span class="pill ${running ? "running" : "stopped"}" id="fixture-pill">
              <span class="dot"></span>${running ? `running :${fixture.port}` : "stopped"}
            </span>
            <button class="btn small" id="fixture-start">Start</button>
            <button class="btn small" id="fixture-stop">Stop</button>
          </div>
          <div style="margin-top:12px">${chips}</div>
        </div>
        <div id="custom-target-block" class="${isCustom ? "" : "hidden"}">
          <div class="form-grid">
            <label class="field"><span>Base URL *</span><input id="ct-baseurl" type="text" spellcheck="false" placeholder="http://127.0.0.1:3112"></label>
            <label class="field"><span>Endpoint path *</span><input id="ct-path" type="text" spellcheck="false" placeholder="/api/items"></label>
            <label class="field"><span>Mode *</span>
              <select id="ct-mode"><option value="offset">offset</option><option value="cursor">cursor</option></select>
            </label>
            <label class="field"><span>Unique row key *</span><input id="ct-uniquekey" type="text" spellcheck="false" placeholder="id"></label>
            <label class="field"><span>Page param (offset)</span><input id="ct-pageparam" type="text" spellcheck="false" placeholder="page"></label>
            <label class="field"><span>Cursor param (cursor)</span><input id="ct-cursorparam" type="text" spellcheck="false" placeholder="cursor"></label>
            <label class="field"><span>Limit param *</span><input id="ct-limitparam" type="text" spellcheck="false" value="limit"></label>
            <label class="field"><span>Default limit *</span><input id="ct-limit" type="number" min="1" value="5"></label>
            <label class="field"><span>Writer method (optional)</span><input id="ct-wmethod" type="text" spellcheck="false" placeholder="POST"></label>
            <label class="field"><span>Writer path (optional)</span><input id="ct-wpath" type="text" spellcheck="false" placeholder="/api/items"></label>
            <label class="field"><span>Writer count</span><input id="ct-wcount" type="number" min="1" value="12"></label>
            <label class="field"><span>Writer interval ms</span><input id="ct-winterval" type="number" min="0" value="25"></label>
            <label class="field" style="grid-column:1/-1"><span>Headers (JSON, optional — sent with every request, e.g. auth)</span><textarea id="ct-headers" rows="2" spellcheck="false" placeholder='{"Authorization": "Bearer <token>"}' style="width:100%;background:transparent;color:inherit;border:1px solid var(--border);border-radius:8px;padding:8px;font:12.5px/1.4 ui-monospace,Menlo,monospace"></textarea></label>
          </div>
          <div class="hint" style="margin-top:8px">The endpoint must return <span class="mono">{ items: [...], total: number, nextCursor? }</span>. Fill writer fields to test stability-under-concurrent-mutation.</div>
          <div id="ct-status" class="mono muted" style="margin-top:8px" role="status"></div>
        </div>
      </div>`;
  }

  function renderRunTab() {
    const panel = $("#tab-run");
    const target = state.configs;
    const fixture = state.fixture;
    const running = fixture && fixture.running;
    const chips = (target.endpoints || [])
      .map(
        (e) =>
          `<span class="chip">${esc(e.name)} <span class="mode-badge ${esc(e.mode)}">${esc(e.mode)}</span></span>`,
      )
      .join(" ");
    const endpointNames =
      state.targetMode === "custom"
        ? [{ name: "custom", mode: $("#ct-mode") ? $("#ct-mode").value : "offset" }]
        : (target.endpoints || []).map((e) => ({ name: e.name, mode: e.mode }));
    const endpoints = endpointNames
      .map(
        (e) => `
        <label class="invariant-row">
          <input type="checkbox" class="ep-check" value="${esc(e.name)}" checked>
          <span class="inv-name">${esc(e.name)} <span class="mode-badge ${esc(e.mode)}">${esc(e.mode)}</span></span>
          <span class="inv-desc">run the battery against this endpoint</span>
        </label>`,
      )
      .join("");

    const invariants = state.invariants
      .map(
        (inv) => `
        <label class="invariant-row">
          <input type="checkbox" class="inv-check" value="${esc(inv.name)}" checked>
          <span class="inv-name">${esc(inv.name)}</span>
          <span class="inv-desc">${esc(inv.description)}</span>
        </label>`,
      )
      .join("");

    panel.innerHTML = `
      ${customTargetFormHtml(target, running, fixture, chips)}
      <div class="card">
        <h2>Endpoints <span class="hint">subset mirrors CLI --endpoint and POST /api/run endpoints</span></h2>
        ${endpoints || '<div class="hint muted">No endpoints configured.</div>'}
      </div>
      <div class="card">
        <h2>Invariants <span class="hint">checked invariants run against every selected endpoint</span></h2>
        ${invariants}
        <div style="margin-top:14px">
          <button class="btn primary" id="run-btn">▶ Run invariants</button>
        </div>
      </div>
      ${historyCardHtml()}`;

    const demoBlock = $("#demo-target-block");
    if (demoBlock) {
      $("#fixture-start").addEventListener("click", () => fixtureAction("start"));
      $("#fixture-stop").addEventListener("click", () => fixtureAction("stop"));
    }
    $("#mode-demo").addEventListener("click", () => {
      state.targetMode = "demo";
      renderRunTab();
    });
    $("#mode-custom").addEventListener("click", () => {
      state.targetMode = "custom";
      renderRunTab();
    });
    $("#run-btn").addEventListener("click", runInvariants);
    loadHistory();
  }

  /** Build a TargetConfig from the custom form; returns null when invalid (status shown inline). */
  function buildCustomConfig() {
    const val = (id) => ($(id) ? $(id).value.trim() : "");
    const baseUrl = val("#ct-baseurl");
    const path = val("#ct-path");
    const uniqueKey = val("#ct-uniquekey");
    const status = $("#ct-status");
    const fail = (msg) => {
      if (status) status.textContent = "✗ " + msg;
      return null;
    };
    if (!/^https?:\/\//.test(baseUrl)) return fail("Base URL must start with http:// or https://");
    if (!path.startsWith("/")) return fail("Endpoint path must start with /");
    if (!uniqueKey) return fail("Unique row key is required (e.g. id)");
    const mode = $("#ct-mode").value;
    const limitParam = val("#ct-limitparam") || "limit";
    const defaultLimit = Math.max(1, Number(val("#ct-limit")) || 5);
    const endpoint = { name: "custom", path, mode, limitParam, defaultLimit, uniqueKey };
    if (mode === "offset") endpoint.pageParam = val("#ct-pageparam") || "page";
    if (mode === "cursor") endpoint.cursorParam = val("#ct-cursorparam") || "cursor";
    const config = { name: "custom", baseUrl, endpoints: [endpoint], writers: [] };
    const headersRaw = val("#ct-headers");
    if (headersRaw) {
      let parsed;
      try {
        parsed = JSON.parse(headersRaw);
      } catch {
        return fail('Headers must be valid JSON, e.g. {"Authorization": "Bearer …"}');
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return fail("Headers must be a JSON object of string → string");
      }
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== "string") return fail(`Header "${k}" must be a string`);
      }
      config.headers = parsed;
    }
    const wpath = val("#ct-wpath");
    if (wpath) {
      if (!wpath.startsWith("/")) return fail("Writer path must start with /");
      config.writers = [
        {
          name: "custom-writer",
          request: { method: val("#ct-wmethod") || "POST", path: wpath },
          count: Math.max(1, Number(val("#ct-wcount")) || 12),
          intervalMs: Math.max(0, Number(val("#ct-winterval")) || 25),
        },
      ];
    }
    return config;
  }

  async function fixtureAction(what) {
    try {
      state.fixture = await apiPost(`/api/fixture/${what}`);
      renderRunTab();
    } catch {
      showBanner();
    }
  }

  async function runInvariants() {
    if (state.running) return;
    const btn = $("#run-btn");
    const invChecked = [...document.querySelectorAll(".inv-check:checked")].map((c) => c.value);
    const epChecked = [...document.querySelectorAll(".ep-check:checked")].map((c) => c.value);
    const epTotal = document.querySelectorAll(".ep-check").length;
    if (epTotal > 0 && epChecked.length === 0) {
      showBanner();
      return;
    }
    const body = {};
    if (invChecked.length) body.invariants = invChecked;
    if (epChecked.length > 0 && epChecked.length < epTotal) body.endpoints = epChecked;
    if (state.targetMode === "custom") {
      const config = buildCustomConfig();
      if (!config) return; // status already shown inline
      body.config = config;
    }
    state.running = true;
    btn.disabled = true;
    btn.textContent = "Running…";
    try {
      const report = await apiPost("/api/run", body);
      state.report = report;
      state.running = false;
      activateTab("results");
    } catch (err) {
      const status = $("#ct-status");
      if (status && state.targetMode === "custom") status.textContent = "✗ run failed — " + (err && err.message ? err.message : "unknown error");
      showBanner();
      state.running = false;
      btn.disabled = false;
      btn.textContent = "▶ Run invariants";
    }
  }

  // ------------------------------------------------ history + export (pro) ----
  async function downloadExport(format) {
    const res = await fetch("/api/export?format=" + format + "&XTransformPort=" + window.XT_PORT);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = format === "md" ? "pageproof-report.md" : "pageproof-report.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function bindExportButtons(root) {
    (root || document).querySelectorAll("[data-export]").forEach((btn) => {
      const label = btn.textContent;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "…";
        try {
          await downloadExport(btn.dataset.export);
          btn.textContent = "✓ downloaded";
        } catch {
          btn.textContent = "✗ failed";
          showBanner();
        } finally {
          setTimeout(() => {
            btn.textContent = label;
            btn.disabled = false;
          }, 1500);
        }
      });
    });
  }

  function historyCardHtml() {
    return `
      <div class="card">
        <h2>Recent runs <span class="hint">last runs across every target — click one to reopen its report</span></h2>
        <div id="history-list" class="history-list"><div class="muted">loading…</div></div>
      </div>`;
  }

  function renderHistory() {
    const list = $("#history-list");
    if (!list) return;
    const entries = state.history ?? [];
    if (entries.length === 0) {
      list.innerHTML = '<div class="muted">no runs recorded yet</div>';
      return;
    }
    list.innerHTML = entries
      .map(
        (e) => `
        <button class="history-item" data-id="${e.id}" type="button">
          <span class="history-target">${esc(e.target)}</span>
          <span class="history-meta">${esc(String(e.at || "").replace("T", " ").slice(0, 19))} · ${esc(e.summary)}</span>
        </button>`,
      )
      .join("");
    list.querySelectorAll(".history-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const entry = (state.history ?? []).find((x) => String(x.id) === btn.dataset.id);
        if (!entry) return;
        state.report = entry.report;
        activateTab("results");
      });
    });
  }

  async function loadHistory() {
    try {
      const data = await api("/api/history");
      state.history = data.entries ?? [];
      renderHistory();
    } catch {
      // history is a pro feature — never break the run tab over it
    }
  }

  // ------------------------------------------------------------ results tab ----
  async function loadResultsTab() {
    const panel = $("#tab-results");
    if (state.report) return renderResults();
    if (state.resultsLoadedEmpty) return renderResults();
    panel.innerHTML = skeletons(3);
    try {
      state.report = await api("/api/report");
      hideBanner();
      renderResults();
    } catch {
      hideBanner(); // a missing report is not an API outage
      panel.innerHTML =
        '<div class="card"><div class="empty-note">No report yet — run the invariants from the Run tab.</div></div>';
      state.resultsLoadedEmpty = true;
    }
  }

  function summaryStrip(report) {
    const s = report.stats;
    return `
      <div class="summary-strip">
        <span class="count pass">✓ ${s.pass} pass</span>
        <span class="count fail">✗ ${s.fail} fail</span>
        <span class="count warn">! ${s.warn} warn</span>
        <span class="meta">${esc(report.meta.target)} · ${s.totalRequests} requests · ${(s.durationMs / 1000).toFixed(2)}s</span>
      </div>`;
  }

  function evidenceHtml(f) {
    const ev = f.evidence || {};
    const out = [];
    if (Array.isArray(ev.duplicateIds) && ev.duplicateIds.length) {
      out.push(
        `<div class="evidence-block"><div class="evidence-label">Duplicated ids</div><div class="id-chips">` +
          ev.duplicateIds.map((id) => `<span class="id-chip dup">${esc(id)}</span>`).join("") + `</div></div>`,
      );
    }
    if (Array.isArray(ev.skippedIds) && ev.skippedIds.length) {
      out.push(
        `<div class="evidence-block"><div class="evidence-label">Skipped ids</div><div class="id-chips">` +
          ev.skippedIds.map((id) => `<span class="id-chip skip">${esc(id)}</span>`).join("") + `</div></div>`,
      );
    }
    if (Array.isArray(ev.probes) && ev.probes.length) {
      out.push(
        `<div class="evidence-block"><div class="evidence-label">Probe results</div><div class="mono muted" style="font-size:12px">` +
          ev.probes.map((p) => esc(JSON.stringify(p))).join("<br>") + `</div></div>`,
      );
    }
    if (ev.firstFetch || ev.secondFetch) {
      out.push(
        `<div class="evidence-block"><div class="evidence-label">Page-repeat probe</div>` +
          `<div class="mono muted" style="font-size:12px">first [${esc((ev.firstFetch || []).join(", "))}] → second [${esc((ev.secondFetch || []).join(", "))}]</div></div>`,
      );
    }
    return out.join("");
  }

  function timelineHtml(stats) {
    const tl = stats.writerTimeline;
    if (!Array.isArray(tl) || tl.length === 0) return "";
    const maxTs = Math.max(...tl.map((b) => b.ts || 0), 1);
    const bars = tl
      .map(
        (b, i) =>
          `<span class="bar ${b.status >= 400 ? "err" : ""}" style="left:${((b.ts || 0) / maxTs) * 100}%" title="insert #${i + 1} · HTTP ${b.status} · ${b.ms}ms · t+${b.ts || 0}ms"></span>`,
      )
      .join("");
    return `
      <div class="evidence-block">
        <div class="evidence-label">Writer timeline — ${tl.length} inserts while the reader paged</div>
        <div class="timeline">${bars}</div>
        <div class="timeline-caption">t=0 → t+${maxTs}ms</div>
      </div>`;
  }

  function extraStats(stats) {
    const known = ["requests", "items", "durationMs", "writerTimeline"];
    const extras = Object.entries(stats)
      .filter(([k, v]) => !known.includes(k) && (typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
      .map(([k, v]) => `${k}: ${esc(String(v))}`);
    return extras.length ? `<div class="mono muted" style="font-size:11.5px;margin-top:6px">${extras.join(" · ")}</div>` : "";
  }

  function resultCard(r) {
    const findings = r.findings
      .map(
        (f) => `
        <div class="finding">
          <div class="finding-head">
            <span class="sev-badge ${esc(f.severity)}">${esc(f.severity)}</span>
            <span class="mono muted">${esc(f.id)}</span>
            <span class="finding-title">${esc(f.title)}</span>
          </div>
          <div class="finding-detail">${esc(f.detail)}</div>
          ${evidenceHtml(f)}
          ${f.fix ? `<div class="fix-line">→ Fix: ${esc(f.fix)}</div>` : ""}
        </div>`,
      )
      .join("");
    const s = r.stats;
    const statsLine = `${s.requests} reqs · ${s.items} items · ${s.durationMs}ms`;
    const badge = r.status === "pass" ? "✓ PASS" : r.status === "fail" ? "✗ FAIL" : "! WARN";
    return `
      <div class="card result-card">
        <div class="result-header">
          <span class="inv-title">${esc(r.invariant)}</span>
          <span class="chip">${esc(r.endpoint)}</span>
          <span class="status-badge ${esc(r.status)}">${badge}</span>
          <span class="stats">${esc(statsLine)}</span>
        </div>
        ${findings}
        ${timelineHtml(s)}
        ${extraStats(s)}
      </div>`;
  }

  function renderResults() {
    const panel = $("#tab-results");
    const report = state.report;
    if (!report) {
      panel.innerHTML = '<div class="card"><div class="empty-note">No report yet.</div></div>';
      return;
    }
    const endpoints = [...new Set(report.results.map((r) => r.endpoint))];
    const grouped = endpoints
      .map((ep) => {
        const rows = report.results.filter((r) => r.endpoint === ep);
        const cards = rows.map(resultCard).join("");
        return `<h2 style="margin:20px 0 10px;font-size:15px">${esc(ep)} <span class="hint muted">endpoint results</span></h2>${cards}`;
      })
      .join("");
    const exportRow = `
      <div class="export-row">
        <button class="btn small" data-export="json" type="button">⬇ JSON</button>
        <button class="btn small" data-export="md" type="button">⬇ MD</button>
        <span class="hint muted">download the current report</span>
      </div>`;
    panel.innerHTML = exportRow + summaryStrip(report) + grouped;
    bindExportButtons(panel);
  }

  // ------------------------------------------------------------ docs tab ----
  async function loadDocsTab() {
    const panel = $("#tab-docs");
    if (state.docsLoaded) return;
    panel.innerHTML = skeletons(4);
    try {
      const docs = await api("/api/docs");
      panel.innerHTML = `<div class="docs">${docs.html}</div>`;
      state.docsLoaded = true;
    } catch {
      showBanner();
      panel.innerHTML = '<div class="empty-note">Could not load docs.</div>';
    }
  }

  // ------------------------------------------------------------ boot ----
  loadRunTab();
})();
