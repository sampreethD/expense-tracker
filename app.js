/* Expense Tracker - browser edition.
   Fetches Gmail alerts with the Gmail API using your own Google login,
   parses them with parsers.js, and keeps your edits in localStorage.
   Nothing is sent to any server: there is no server. */
(function () {
  "use strict";

  var VERSION = "1.0.0";
  var SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
  var LS = {
    clientId: "expense_client_id",
    rows: "expense_rows_v1",
    over: "expense_over_v1"
  };
  var MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  var CONCURRENCY = 6;

  var STATE = { months: {}, clientId: "", token: null, tokenExpiry: 0, syncing: false };
  var ROWS = [], CURRENT = "", filterQ = "", filterCat = "";

  /* ---------------------------------------------------------------- utils */
  var $ = function (id) { return document.getElementById(id); };
  var inr = function (n) { return "₹" + Math.round(n).toLocaleString("en-IN"); };
  var inr2 = function (n) { return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var short = function (n) { return n >= 1e7 ? (n / 1e7).toFixed(1) + "Cr" : n >= 1e5 ? (n / 1e5).toFixed(1) + "L" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n)); };
  var dayLabel = function (d) { var x = new Date(d + "T00:00:00"); return x.getDate() + " " + MONTH_NAMES[x.getMonth()].slice(0, 3); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };

  function status(msg, kind) {
    var el = $("status");
    el.textContent = msg || "";
    el.className = "status" + (msg ? " on" : "") + (kind ? " " + kind : "");
    if (kind === "ok") setTimeout(function () { el.className = "status"; }, 7000);
  }

  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { status("Could not save locally: " + e.message, "err"); } }
  function read(key, fallback) { try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }

  /* ---------------------------------------------------------------- gmail */
  function loadClientId() {
    STATE.clientId = localStorage.getItem(LS.clientId) || window.EXPENSE_CLIENT_ID || "";
    return STATE.clientId;
  }

  function ensureToken(interactive) {
    return new Promise(function (resolve, reject) {
      if (STATE.token && Date.now() < STATE.tokenExpiry - 30000) return resolve(STATE.token);
      if (!STATE.clientId) return reject(new Error("No Google OAuth client ID set. Open Setup and paste one."));
      if (!window.google || !google.accounts || !google.accounts.oauth2) {
        return reject(new Error("Google sign-in library did not load. Check your connection and reload."));
      }
      var client = google.accounts.oauth2.initTokenClient({
        client_id: STATE.clientId,
        scope: SCOPE,
        callback: function (resp) {
          if (resp.error) return reject(new Error("Google sign-in failed: " + resp.error));
          STATE.token = resp.access_token;
          STATE.tokenExpiry = Date.now() + (Number(resp.expires_in || 3600) * 1000);
          resolve(STATE.token);
        }
      });
      client.requestAccessToken({ prompt: interactive ? "consent" : "" });
    });
  }

  function b64urlDecode(data) {
    if (!data) return "";
    var s = data.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    try {
      var bin = atob(s);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder("utf-8").decode(bytes);
    } catch (e) { return ""; }
  }

  function partBody(payload) {
    var out = { html: "", text: "" };
    (function walk(part) {
      if (!part) return;
      var mime = part.mimeType || "";
      if (part.filename) return;                                  // skip attachments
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

  async function gmailGet(path, token) {
    var res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      headers: { Authorization: "Bearer " + token }
    });
    if (res.status === 401) { STATE.token = null; throw new Error("Google session expired — click Sync again."); }
    if (!res.ok) {
      var body = await res.text();
      throw new Error("Gmail API " + res.status + ": " + body.slice(0, 200));
    }
    return res.json();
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

  async function syncMonth(key) {
    if (STATE.syncing) return;
    STATE.syncing = true;
    var btn = $("syncBtn");
    btn.disabled = true;
    btn.textContent = "Syncing…";
    try {
      var token = await ensureToken(true);
      var win = monthWindow(key);
      var ids = [];
      status("Listing alerts for " + key + "…");
      for (var s = 0; s < EP.SOURCES.length; s++) {
        var src = EP.SOURCES[s][0], q = EP.SOURCES[s][1];
        var pageToken = null, pages = 0;
        do {
          var url = "messages?maxResults=100&q=" + encodeURIComponent(win + " " + q) + (pageToken ? "&pageToken=" + pageToken : "");
          var list = await gmailGet(url, token);
          (list.messages || []).forEach(function (m) { ids.push({ id: m.id, source: src }); });
          pageToken = list.nextPageToken;
          pages++;
        } while (pageToken && pages < 5);
      }
      var uniq = {}, todo = ids.filter(function (m) { return uniq[m.id] ? false : (uniq[m.id] = true); });
      status("Reading " + todo.length + " messages…");
      var rows = [];
      await pool(todo, async function (item) {
        var msg = await gmailGet("messages/" + item.id + "?format=full", token);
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

      var cache = read(LS.rows, {});
      cache[key] = { rows: EP.dedupe(rows), at: new Date().toISOString() };
      store(LS.rows, cache);
      rebuildMonths();
      status("Synced " + key + ": " + cache[key].rows.length + " transactions found.", "ok");
      await loadMonth(key);
    } catch (e) {
      status("Sync failed: " + e.message, "err");
    } finally {
      STATE.syncing = false;
      btn.disabled = false;
      btn.textContent = "Sync Gmail";
    }
  }

  /* ---------------------------------------------------------------- data */
  function overrides() { return read(LS.over, {}); }

  function rowsFor(key) {
    var cache = read(LS.rows, {});
    var base = (cache[key] && cache[key].rows) || [];
    var over = overrides();
    return base.map(function (r) {
      var o = over[r.id];
      var row = Object.assign({}, r);
      if (o) {
        if (o.amount !== undefined) row.amount = o.amount;
        if (o.category !== undefined) row.category = o.category;
        if (o.merchant !== undefined) row.merchant = o.merchant;
        if (o.ignored) row.ignored = true;
        row.manual = true;
      }
      return row;
    }).filter(function (r) { return !r.ignored; });
  }

  function rebuildMonths() {
    var cache = read(LS.rows, {});
    var months = {};
    Object.keys(cache).forEach(function (k) {
      var rows = rowsFor(k);
      var deb = rows.filter(function (r) { return r.type === "Debit"; });
      months[k] = {
        total: deb.reduce(function (s, r) { return s + (r.amount || 0); }, 0),
        count: deb.length,
        blank: deb.filter(function (r) { return r.amount === null; }).length,
        at: cache[k].at
      };
    });
    STATE.months = months;
  }

  /* ---------------------------------------------------------------- render */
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
      b.onclick = function () { CURRENT = k; loadMonth(k); };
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
    var idx = keys.indexOf(CURRENT);
    var delta = "";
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
    $("yearSub").textContent = count + " transactions across " + Object.keys(STATE.months).length + " synced months";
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
          '<td class="dim">' + esc(r.account ? "••••" : "—") + '</td>' +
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
  function saveCell(el) {
    var id = el.closest("tr").dataset.id;
    var field = el.dataset.field;
    var over = overrides();
    var o = over[id] || {};
    if (field === "amount") {
      var raw = el.value.trim();
      if (raw === "") o.amount = null;
      else {
        var val = Number(raw.replace(/,/g, "").replace(/[₹\s]/g, ""));
        if (!isFinite(val) || val < 0) { status("Amount must be a number.", "err"); el.value = ""; return; }
        o.amount = Math.round(val * 100) / 100;
      }
    } else if (field === "category") {
      o.category = el.value;
    } else if (field === "merchant") {
      o.merchant = el.value.trim().slice(0, 80);
    }
    o.updatedAt = new Date().toISOString();
    over[id] = o;
    store(LS.over, over);
    var row = ROWS.find(function (r) { return r.id === id; });
    if (row) { Object.assign(row, { amount: o.amount !== undefined ? o.amount : row.amount, category: o.category || row.category, merchant: o.merchant !== undefined ? o.merchant : row.merchant, manual: true }); }
    rebuildMonths();
    renderAll();
    var f = $("f-" + id);
    if (f) { f.classList.add("on"); setTimeout(function () { f.classList.remove("on"); }, 1400); }
    status("Saved locally.", "ok");
  }

  function hideRow(id) {
    var over = overrides();
    var o = over[id] || {};
    o.ignored = true;
    o.updatedAt = new Date().toISOString();
    over[id] = o;
    store(LS.over, over);
    ROWS = ROWS.filter(function (r) { return r.id !== id; });
    rebuildMonths();
    renderAll();
    status("Row hidden. It stays out of the totals and out of future syncs.", "ok");
  }

  /* ---------------------------------------------------------------- flow */
  async function loadMonth(key) {
    CURRENT = key || CURRENT;
    ROWS = rowsFor(CURRENT);
    var cache = read(LS.rows, {});
    var meta = cache[CURRENT];
    $("syncmeta").innerHTML = meta
      ? "synced<br>" + new Date(meta.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
      : "not synced yet";
    renderAll();
  }

  function openSetup() {
    $("setup").classList.add("open");
    $("clientIdInput").value = STATE.clientId || "";
  }

  function init() {
    loadClientId();
    var cache = read(LS.rows, {});
    var keys = Object.keys(cache).sort();
    CURRENT = keys.length ? keys[keys.length - 1] : new Date().toISOString().slice(0, 7);
    rebuildMonths();
    loadMonth(CURRENT);

    $("q").oninput = function (e) { filterQ = e.target.value.trim().toLowerCase(); renderTable(); };
    $("catFilter").onchange = function (e) { filterCat = e.target.value; renderTable(); };
    $("syncBtn").onclick = function () { syncMonth(CURRENT); };
    $("setupBtn").onclick = openSetup;
    $("setupClose").onclick = function () { $("setup").classList.remove("open"); };
    $("clientSave").onclick = function () {
      var v = $("clientIdInput").value.trim();
      if (!v) { status("Paste a client ID first.", "err"); return; }
      localStorage.setItem(LS.clientId, v);
      STATE.clientId = v;
      $("setup").classList.remove("open");
      status("Client ID saved. Click Sync Gmail.", "ok");
    };
    EP.CAT_NAMES.forEach(function (c) {
      var o = document.createElement("option"); o.value = c; o.textContent = c;
      $("catFilter").appendChild(o);
    });
    $("version").textContent = "v" + VERSION;
    if (!STATE.clientId) { openSetup(); status("One-time setup: paste a Google OAuth client ID, then Sync.", ""); }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
