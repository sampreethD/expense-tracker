/* Expense Tracker - Supabase edition.
   Login: Google SSO through Supabase Auth (the same token is reused for Gmail read).
   Data:  Postgres table public.tx, row-level security keyed on auth.uid().
   Sync:  Gmail API -> parse -> upsert -> every signed-in device reads the same rows. */
(function () {
  "use strict";

  var VERSION = "2.0.0";
  var SCOPE_MAIL = "https://www.googleapis.com/auth/gmail.readonly";
  var LS = { cfg: "expense_supabase_cfg", month: "expense_month", pending: "expense_pending_sync" };
  var MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  var CONCURRENCY = 6;
  var TABLE = "tx";

  var STATE = { cfg: null, sb: null, session: null, gmailToken: null, rows: [], months: {}, syncing: false, booted: false };
  var ROWS = [], CURRENT = "", filterQ = "", filterCat = "";

  /* ---------------------------------------------------------------- helpers */
  var $ = function (id) { return document.getElementById(id); };
  var inr = function (n) { return "₹" + Math.round(n).toLocaleString("en-IN"); };
  var inr2 = function (n) { return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var short = function (n) { return n >= 1e7 ? (n / 1e7).toFixed(1) + "Cr" : n >= 1e5 ? (n / 1e5).toFixed(1) + "L" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n)); };
  var dayLabel = function (d) { var x = new Date(d + "T00:00:00"); return x.getDate() + " " + MONTH_NAMES[x.getMonth()].slice(0, 3); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };

  function status(msg, kind) {
    var el = $("status");
    if (!el) return;
    el.textContent = msg || "";
    el.className = "status" + (msg ? " on" : "") + (kind ? " " + kind : "");
    if (kind === "ok") setTimeout(function () { el.className = "status"; }, 6000);
  }

  /* ---------------------------------------------------------------- config */
  function readConfig() {
    if (window.EXPENSE_CONFIG && window.EXPENSE_CONFIG.url && window.EXPENSE_CONFIG.key) return window.EXPENSE_CONFIG;
    try {
      var raw = localStorage.getItem(LS.cfg);
      if (raw) {
        var c = JSON.parse(raw);
        if (c.url && c.key) return c;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function saveConfig(url, key) {
    var cfg = { url: url.replace(/\/+$/, ""), key: key };
    localStorage.setItem(LS.cfg, JSON.stringify(cfg));
    STATE.cfg = cfg;
    return cfg;
  }

  /* ---------------------------------------------------------------- auth */
  function signIn() {
    if (!STATE.sb) return;
    STATE.sb.auth.signInWithOAuth({
      provider: "google",
      options: {
        scopes: SCOPE_MAIL,
        queryParams: { access_type: "offline", prompt: "consent" },
        redirectTo: location.origin + location.pathname
      }
    });
  }

  async function signOut() {
    try { await STATE.sb.auth.signOut(); } catch (e) { /* ignore */ }
    STATE.session = null;
    STATE.gmailToken = null;
    STATE.rows = [];
    showLogin();
  }

  function showLogin() {
    $("login").classList.add("open");
    $("app").classList.add("hidden");
    $("who").textContent = "";
  }

  function showApp(session) {
    $("login").classList.remove("open");
    $("app").classList.remove("hidden");
    var email = (session.user && session.user.email) || "signed in";
    $("who").textContent = email;
  }

  /* ---------------------------------------------------------------- gmail */
  async function gmailGet(path) {
    if (!STATE.gmailToken) throw new Error("Google read token is missing or expired — click Reconnect Google.");
    var res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      headers: { Authorization: "Bearer " + STATE.gmailToken }
    });
    if (res.status === 401) throw new Error("Google token expired — click Reconnect Google, then Sync again.");
    if (!res.ok) {
      var body = await res.text();
      throw new Error("Gmail API " + res.status + ": " + body.slice(0, 180));
    }
    return res.json();
  }

  function b64urlDecode(data) {
    if (!data) return "";
    var s = data.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    try {
      var bin = atob(s), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder("utf-8").decode(bytes);
    } catch (e) { return ""; }
  }

  function partBody(payload) {
    var out = { html: "", text: "" };
    (function walk(part) {
      if (!part) return;
      var mime = part.mimeType || "";
      if (part.filename) return;
      if (part.body && part.body.data) {
        if (mime === "text/html") out.html += b64urlDecode(part.body.data);
        else if (mime === "text/plain") out.text += b64urlDecode(part.body.data);
      }
      (part.parts || []).forEach(walk);
    })(payload);
    return out.html || out.text || "";
  }

  function headerValue(headers, name) {
    for (var i = 0; i < (headers || []).length; i++) {
      if (headers[i].name.toLowerCase() === name.toLowerCase()) return headers[i].value;
    }
    return "";
  }

  function monthWindow(key) {
    var y = Number(key.slice(0, 4)), m = Number(key.slice(5, 7));
    var ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
    var p = function (n) { return String(n).padStart(2, "0"); };
    return "after:" + y + "/" + p(m) + "/01 before:" + ny + "/" + p(nm) + "/01";
  }

  async function pool(items, worker, limit, onDone) {
    var i = 0, done = 0;
    async function run() {
      while (i < items.length) {
        var idx = i++;
        try { await worker(items[idx], idx); } catch (e) { /* one bad message must not kill the sync */ }
        done++;
        if (onDone) onDone(done, items.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  }

  async function fetchMonthFromGmail(key) {
    var win = monthWindow(key);
    var ids = [];
    for (var s = 0; s < EP.SOURCES.length; s++) {
      var src = EP.SOURCES[s][0], q = EP.SOURCES[s][1];
      var pageToken = null, pages = 0;
      do {
        var url = "messages?maxResults=100&q=" + encodeURIComponent(win + " " + q) + (pageToken ? "&pageToken=" + pageToken : "");
        var list = await gmailGet(url);
        (list.messages || []).forEach(function (m) { ids.push({ id: m.id, source: src }); });
        pageToken = list.nextPageToken;
        pages++;
      } while (pageToken && pages < 5);
    }
    var seen = {}, todo = ids.filter(function (m) { return seen[m.id] ? false : (seen[m.id] = true); });
    status("Reading " + todo.length + " messages from Gmail…");
    var rows = [];
    await pool(todo, async function (item) {
      var msg = await gmailGet("messages/" + item.id + "?format=full");
      var headers = msg.payload ? msg.payload.headers : [];
      var parsed = {
        id: item.id,
        subject: headerValue(headers, "Subject"),
        date: new Date(Number(msg.internalDate || Date.now())).toISOString(),
        body: partBody(msg.payload)
      };
      var row = item.source === "HDFC FD" ? EP.extractFd(parsed, item.source) : EP.extract(parsed, item.source);
      if (row) rows.push(row);
    }, CONCURRENCY, function (d, t) { status("Reading messages… " + d + "/" + t); });
    return EP.dedupe(rows);
  }

  /* ---------------------------------------------------------------- database */
  function dbRows(rows) {
    return rows.map(function (r) {
      return {
        msg_id: r.id, date: r.date, amount: r.amount, type: r.type,
        merchant: r.merchant || "", category: r.category || "Other",
        account: r.account || "", method: r.method || "", ref: r.ref || "",
        subject: r.subject || ""
      };
    });
  }

  async function loadAll(quiet) {
    var res = await STATE.sb.from(TABLE).select("*").eq("ignored", false).order("date", { ascending: true });
    if (res.error) throw new Error("Database read failed: " + res.error.message);
    STATE.rows = (res.data || []).map(function (r) {
      return {
        id: r.msg_id, date: r.date, amount: r.amount === null ? null : Number(r.amount),
        type: r.type, merchant: r.merchant, category: r.category, method: r.method,
        account: r.account, manual: !!r.manual
      };
    });
    rebuildMonths();
    if (!CURRENT) CURRENT = latestMonth();
    ROWS = STATE.rows.filter(function (r) { return r.date.slice(0, 7) === CURRENT; });
    if (!quiet) renderAll();
  }

  async function syncMonth(key) {
    if (STATE.syncing) return;
    if (!STATE.session) { showLogin(); return; }
    STATE.syncing = true;
    var btn = $("syncBtn");
    btn.disabled = true;
    btn.textContent = "Syncing…";
    try {
      var fresh = await fetchMonthFromGmail(key);

      // never overwrite a row the user has edited by hand
      var existing = await STATE.sb.from(TABLE).select("msg_id,manual").eq("manual", true)
        .gte("date", key + "-01").lte("date", key + "-31");
      if (existing.error) throw new Error("Database read failed: " + existing.error.message);
      var locked = {};
      (existing.data || []).forEach(function (r) { locked[r.msg_id] = true; });
      var toWrite = dbRows(fresh.filter(function (r) { return !locked[r.id]; }));

      if (toWrite.length) {
        status("Saving " + toWrite.length + " transactions…");
        var up = await STATE.sb.from(TABLE).upsert(toWrite, { onConflict: "user_id,msg_id" });
        if (up.error) throw new Error("Database write failed: " + up.error.message);
      }
      await loadAll();
      status("Synced " + key + ": " + fresh.length + " transactions found, " + toWrite.length + " written. Now on every device.", "ok");
    } catch (e) {
      status("Sync failed: " + e.message, "err");
    } finally {
      STATE.syncing = false;
      btn.disabled = false;
      btn.textContent = "Sync Gmail";
    }
  }

  async function patchRow(id, fields) {
    var res = await STATE.sb.from(TABLE).update(Object.assign({ manual: true, updated_at: new Date().toISOString() }, fields))
      .eq("msg_id", id);
    if (res.error) throw new Error(res.error.message);
  }

  /* ---------------------------------------------------------------- derived */
  function rebuildMonths() {
    var months = {};
    STATE.rows.forEach(function (r) {
      var k = r.date.slice(0, 7);
      var m = months[k] || (months[k] = { total: 0, count: 0, blank: 0, credits: 0 });
      if (r.type === "Debit") {
        m.count++;
        if (r.amount === null) m.blank++; else m.total += r.amount;
      } else {
        m.credits += r.amount || 0;
      }
    });
    STATE.months = months;
  }

  function latestMonth() {
    var keys = Object.keys(STATE.months).sort();
    return keys.length ? keys[keys.length - 1] : new Date().toISOString().slice(0, 7);
  }

  function stats() {
    var deb = ROWS.filter(function (r) { return r.type === "Debit"; });
    var priced = deb.filter(function (r) { return r.amount !== null; });
    var total = priced.reduce(function (s, r) { return s + r.amount; }, 0);
    var credits = ROWS.filter(function (r) { return r.type === "Credit"; }).reduce(function (s, r) { return s + (r.amount || 0); }, 0);
    var days = new Set(priced.map(function (r) { return r.date; })).size;
    var largest = priced.reduce(function (m, r) { return r.amount > m.amount ? r : m; }, { amount: 0, merchant: "" });
    var cat = {};
    priced.forEach(function (r) { cat[r.category] = (cat[r.category] || 0) + r.amount; });
    return {
      total: total, credits: credits, count: deb.length, days: days, largest: largest,
      blank: ROWS.filter(function (r) { return r.amount === null; }).length,
      catList: Object.keys(cat).map(function (k) { return [k, cat[k]]; }).sort(function (a, b) { return b[1] - a[1]; })
    };
  }

  /* ---------------------------------------------------------------- render */
  function renderMonths() {
    var el = $("months");
    el.innerHTML = "";
    var year = CURRENT ? Number(CURRENT.slice(0, 4)) : new Date().getFullYear();
    MONTH_NAMES.forEach(function (name, i) {
      var k = year + "-" + String(i + 1).padStart(2, "0");
      var m = STATE.months[k];
      var b = document.createElement("button");
      b.className = "chip" + (m ? "" : " empty");
      b.setAttribute("aria-selected", k === CURRENT ? "true" : "false");
      b.innerHTML = name.slice(0, 3) + "<small>" + (m ? short(m.total) : "—") + "</small>";
      b.onclick = function () { CURRENT = k; ROWS = STATE.rows.filter(function (r) { return r.date.slice(0, 7) === CURRENT; }); renderAll(); };
      el.appendChild(b);
    });
    var active = el.querySelector('[aria-selected="true"]');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest", inline: "center" });
  }

  function renderHero() {
    var st = stats();
    var y = CURRENT.slice(0, 4), m = Number(CURRENT.slice(5, 7));
    $("heroLabel").textContent = MONTH_NAMES[m - 1] + " " + y + " · total spent";
    $("heroTotal").textContent = Math.round(st.total).toLocaleString("en-IN");
    var keys = Object.keys(STATE.months).sort();
    var idx = keys.indexOf(CURRENT), delta = "";
    if (idx > 0) {
      var prev = STATE.months[keys[idx - 1]];
      if (prev && prev.total > 0) {
        var pct = (st.total - prev.total) / prev.total * 100;
        var cls = Math.abs(pct) < 1 ? "flat" : pct > 0 ? "up" : "down";
        delta = ' &nbsp; <span class="delta ' + cls + '">' + (pct > 0 ? "▲" : pct < 0 ? "▼" : "•") + " " +
          Math.abs(pct).toFixed(0) + "% vs " + MONTH_NAMES[Number(keys[idx - 1].slice(5)) - 1] + "</span>";
      }
    }
    var bits = [st.count + " transactions"];
    if (st.blank) bits.push(st.blank + " awaiting amount");
    bits.push("across " + st.days + " active days");
    $("heroSub").innerHTML = bits.join(" · ") + delta;

    var yearTotal = Object.keys(STATE.months).reduce(function (s, k) { return s + STATE.months[k].total; }, 0);
    var count = Object.keys(STATE.months).reduce(function (s, k) { return s + STATE.months[k].count; }, 0);
    $("yearTotal").textContent = Math.round(yearTotal).toLocaleString("en-IN");
    $("yearSub").textContent = count + " transactions across " + Object.keys(STATE.months).length + " months · synced to your account";
  }

  function renderKpis() {
    var st = stats();
    var cards = [
      ["Transactions", st.count, (st.count - st.blank) + " with an amount"],
      ["Average per active day", inr(st.days ? st.total / st.days : 0), st.days + " days with a debit"],
      ["Largest payment", inr(st.largest.amount), st.largest.amount ? esc((st.largest.merchant || "").slice(0, 26)) : "—"],
      ["Refunds & credits", inr(st.credits), st.credits ? "money back in" : "none this month"],
      ["Net outflow", inr(st.total - st.credits), "spend minus credits"],
      ["Top category", st.catList.length ? st.catList[0][0] : "—", st.catList.length ? inr(st.catList[0][1]) : "—"]
    ];
    $("kpis").innerHTML = cards.map(function (c, i) {
      return '<div class="kpi anim" style="animation-delay:' + (i * 35) + 'ms"><div class="label">' + c[0] +
        '</div><div class="v">' + c[1] + '</div><div class="n">' + c[2] + '</div></div>';
    }).join("");
  }

  function renderCats() {
    var st = stats();
    var el = $("cats");
    if (!st.catList.length) { el.innerHTML = '<div class="empty-msg">Nothing synced for this month yet.</div>'; return; }
    var max = st.catList[0][1];
    el.innerHTML = st.catList.map(function (pair) {
      var share = st.total ? (pair[1] / st.total * 100) : 0;
      return '<div class="cat"><div class="name">' + esc(pair[0]) + '</div>' +
        '<div class="track"><div class="fill" style="width:' + Math.max(2, pair[1] / max * 100) + '%"></div></div>' +
        '<div class="amt">' + inr(pair[1]) + '<span>' + share.toFixed(1) + '%</span></div></div>';
    }).join("");
    $("catHint").textContent = st.catList.length + " categories";
  }

  function renderDaily() {
    var y = Number(CURRENT.slice(0, 4)), m = Number(CURRENT.slice(5, 7));
    var days = new Date(y, m, 0).getDate();
    var per = new Array(days).fill(0);
    ROWS.filter(function (r) { return r.type === "Debit" && r.amount !== null; }).forEach(function (r) {
      var d = Number(r.date.slice(8, 10));
      if (d >= 1 && d <= days) per[d - 1] += r.amount;
    });
    var max = Math.max.apply(null, [1].concat(per));
    $("daily").innerHTML = per.map(function (v, i) {
      return '<div class="d' + (v ? " on" : "") + '" style="height:' + (v ? Math.max(3, v / max * 100) : 2) +
        '%" data-tip="' + (i + 1) + " " + MONTH_NAMES[m - 1].slice(0, 3) + ": " + inr(v) + '"></div>';
    }).join("");
    $("axisA").textContent = "1 " + MONTH_NAMES[m - 1].slice(0, 3);
    $("axisB").textContent = days + " " + MONTH_NAMES[m - 1].slice(0, 3);
    $("dayHint").textContent = "peak " + inr(max);
  }

  function renderTable() {
    var list = ROWS.filter(function (r) {
      if (filterCat && r.category !== filterCat) return false;
      if (filterQ && ((r.merchant || "") + " " + r.category + " " + r.method).toLowerCase().indexOf(filterQ) < 0) return false;
      return true;
    });
    var tb = $("tbody");
    if (!list.length) {
      tb.innerHTML = '<tr><td colspan="7"><div class="empty-msg">Nothing here yet — click “Sync Gmail”.</div></td></tr>';
    } else {
      tb.innerHTML = list.map(function (r) {
        var pending = r.amount === null;
        return '<tr class="' + (r.type === "Credit" ? "credit" : "") + (pending ? " pending" : "") + '" data-id="' + esc(r.id) + '">' +
          '<td class="date">' + dayLabel(r.date) + '</td>' +
          '<td><input class="cell merch" value="' + esc(r.merchant) + '" data-field="merchant" aria-label="Merchant"></td>' +
          '<td><select class="cell cat-sel" data-field="category" aria-label="Category">' +
            EP.CAT_NAMES.map(function (c) { return '<option' + (c === r.category ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") +
          '</select></td>' +
          '<td class="dim">' + esc(r.method) + '</td>' +
          '<td class="dim">' + (r.account ? "••••" : "—") + '</td>' +
          '<td class="num"><input class="cell amount' + (pending ? " blank" : "") + '" inputmode="decimal" data-field="amount" value="' +
            (pending ? "" : r.amount) + '" placeholder="amount pending" aria-label="Amount"></td>' +
          '<td class="rowend">' + (r.manual ? '<span class="manual-dot" title="edited by you"></span>' : '') +
            '<button class="rowbtn" data-hide="1" title="Hide this row">hide</button>' +
            ' <span class="flash" id="f-' + esc(r.id) + '">saved</span></td></tr>';
      }).join("");
      Array.prototype.forEach.call(tb.querySelectorAll("input.cell,select.cell"), function (el) {
        el.addEventListener("change", function () { saveCell(el); });
        el.addEventListener("keydown", function (e) { if (e.key === "Enter") el.blur(); });
      });
      Array.prototype.forEach.call(tb.querySelectorAll("[data-hide]"), function (btn) {
        btn.addEventListener("click", function () { hideRow(btn.closest("tr").dataset.id); });
      });
    }
    var st = stats();
    $("count").textContent = list.length + " rows · " + inr(st.total) + " spent";
  }

  function renderAll() { renderMonths(); renderHero(); renderKpis(); renderCats(); renderDaily(); renderTable(); }

  /* ---------------------------------------------------------------- edits */
  async function saveCell(el) {
    var id = el.closest("tr").dataset.id;
    var field = el.dataset.field;
    var fields = {};
    if (field === "amount") {
      var raw = el.value.trim();
      if (raw === "") fields.amount = null;
      else {
        var val = Number(raw.replace(/,/g, "").replace(/[₹\s]/g, ""));
        if (!isFinite(val) || val < 0) { status("Amount must be a number.", "err"); el.value = ""; return; }
        fields.amount = Math.round(val * 100) / 100;
      }
    } else if (field === "category") fields.category = el.value;
    else if (field === "merchant") fields.merchant = el.value.trim().slice(0, 80);

    var row = STATE.rows.find(function (r) { return r.id === id; });
    var before = row ? Object.assign({}, row) : null;
    if (row) { Object.assign(row, fields, { manual: true }); }
    rebuildMonths();
    ROWS = STATE.rows.filter(function (r) { return r.date.slice(0, 7) === CURRENT; });
    renderAll();
    try {
      await patchRow(id, fields);
      var f = $("f-" + id);
      if (f) { f.classList.add("on"); setTimeout(function () { f.classList.remove("on"); }, 1400); }
      status("Saved to your account — visible on every device.", "ok");
    } catch (e) {
      if (row && before) Object.assign(row, before);
      rebuildMonths();
      ROWS = STATE.rows.filter(function (r) { return r.date.slice(0, 7) === CURRENT; });
      renderAll();
      status("Could not save: " + e.message, "err");
    }
  }

  async function hideRow(id) {
    try {
      await patchRow(id, { ignored: true });
      STATE.rows = STATE.rows.filter(function (r) { return r.id !== id; });
      rebuildMonths();
      ROWS = STATE.rows.filter(function (r) { return r.date.slice(0, 7) === CURRENT; });
      renderAll();
      status("Row hidden. It stays out of the totals on every device.", "ok");
    } catch (e) {
      status("Could not hide: " + e.message, "err");
    }
  }

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    var session = STATE.session;
    STATE.gmailToken = session.provider_token || null;
    showApp(session);
    try {
      await loadAll();
      if (!STATE.gmailToken) status("Signed in, but Google did not return a Gmail token — click Reconnect Google.", "err");
    } catch (e) {
      status(e.message, "err");
    }
    if (!STATE.booted) {
      STATE.booted = true;
      STATE.sb.channel("tx-live")
        .on("postgres_changes", { event: "*", schema: "public", table: TABLE }, function () {
          clearTimeout(STATE.reloadTimer);
          STATE.reloadTimer = setTimeout(function () { loadAll(true).then(renderAll).catch(function () {}); }, 600);
        })
        .subscribe();
    }
  }

  async function start() {
    STATE.cfg = readConfig();
    if (!STATE.cfg) { showLogin(); openSetup(true); return; }
    if (!window.supabase || !window.supabase.createClient) {
      status("Supabase library did not load. Check your connection and reload.", "err");
      return;
    }
    STATE.sb = window.supabase.createClient(STATE.cfg.url, STATE.cfg.key);

    STATE.sb.auth.onAuthStateChange(function (event, session) {
      if (session) { STATE.session = session; if (!STATE.booted) boot(); }
      else { STATE.session = null; showLogin(); }
    });

    var res = await STATE.sb.auth.getSession();
    if (res.data && res.data.session) {
      STATE.session = res.data.session;
      await boot();
    } else {
      showLogin();
    }
  }

  function openSetup(force) {
    $("setup").classList.add("open");
    if (STATE.cfg) { $("sbUrl").value = STATE.cfg.url; $("sbKey").value = STATE.cfg.key; }
    if (force) $("setupClose").style.display = "none";
  }

  function init() {
    $("loginBtn").onclick = signIn;
    $("signOutBtn").onclick = signOut;
    $("reconnectBtn").onclick = signIn;
    $("syncBtn").onclick = function () { syncMonth(CURRENT || latestMonth()); };
    $("setupBtn").onclick = function () { openSetup(false); };
    $("setupClose").onclick = function () { $("setup").classList.remove("open"); };
    $("cfgSave").onclick = function () {
      var url = $("sbUrl").value.trim(), key = $("sbKey").value.trim();
      if (!url || !key) { status("Both the project URL and the anon key are needed.", "err"); return; }
      saveConfig(url, key);
      location.reload();
    };
    $("q").oninput = function (e) { filterQ = e.target.value.trim().toLowerCase(); renderTable(); };
    $("catFilter").onchange = function (e) { filterCat = e.target.value; renderTable(); };
    EP.CAT_NAMES.forEach(function (c) {
      var o = document.createElement("option"); o.value = c; o.textContent = c;
      $("catFilter").appendChild(o);
    });
    $("version").textContent = "v" + VERSION;
    start().catch(function (e) { status("Startup failed: " + e.message, "err"); });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
