/* Expense Tracker - v4.
   Login: Google Identity Services. The token comes straight back to this page,
          so there is no redirect URL, no Site URL and no localhost:3000 bounce.
   Data:  Supabase Edge Function "tx", which validates that Google token and
          reads/writes public.tx with the service role. No database key in the browser. */
(function () {
  "use strict";

  var VERSION = "4.4.0";
  var SCOPES = "https://www.googleapis.com/auth/gmail.readonly";
  var LS = { clientId: "expense_client_id", month: "expense_month", pending: "expense_pending_sync" };
  var MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  var CONCURRENCY = 6;

  var STATE = {
    clientId: "", fnUrl: "", token: null, tokenExpiry: 0,
    rows: {}, months: {}, syncing: false
  };
  var ROWS = [], CURRENT = "", filterQ = "", filterCat = "";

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
  function loadConfig() {
    var c = window.EXPENSE_CONFIG || {};
    STATE.fnUrl = c.fn || "";
    STATE.clientId = localStorage.getItem(LS.clientId) || c.clientId || "";
    return STATE;
  }

  /* Fetch the app's own client ID from our backend, so no browser ever asks for it. */
  async function bootstrapClientId() {
    if (STATE.clientId || !STATE.fnUrl) return STATE.clientId;
    try {
      var res = await fetch(STATE.fnUrl + "?config=1");
      var body = await res.json();
      if (body && body.clientId) {
        STATE.clientId = body.clientId;
        localStorage.setItem(LS.clientId, body.clientId);
      }
    } catch (e) { /* fall through to the setup panel */ }
    return STATE.clientId;
  }

  /* ---------------------------------------------------------------- auth */
  function ensureToken(interactive) {
    return new Promise(function (resolve, reject) {
      if (STATE.token && Date.now() < STATE.tokenExpiry - 30000) return resolve(STATE.token);
      if (!STATE.clientId) return reject(new Error("No Google client ID yet — open Setup and paste one."));
      if (!window.google || !google.accounts || !google.accounts.oauth2) {
        return reject(new Error("Google sign-in library did not load. Check your connection and reload."));
      }
      var isMobile = /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(navigator.userAgent);
      var settled = false;
      var client = google.accounts.oauth2.initTokenClient({
        client_id: STATE.clientId,
        scope: SCOPES,
        ux_mode: isMobile ? "redirect" : "popup",
        callback: function (resp) {
          settled = true;
          if (resp.error) return reject(new Error("Google sign-in failed: " + resp.error));
          STATE.token = resp.access_token;
          STATE.tokenExpiry = Date.now() + (Number(resp.expires_in || 3600) * 1000);
          resolve(STATE.token);
        }
      });
      if (isMobile) {
        localStorage.setItem(LS.pending, "1");
        status("Taking you to Google…");
      } else {
        status("Approve the Google sign-in in the popup…");
        setTimeout(function () {
          if (!settled) reject(new Error("Google sign-in did not finish. If a popup was blocked, allow popups for this site and retry."));
        }, 120000);
      }
      client.requestAccessToken({ prompt: interactive ? "consent" : "" });
    });
  }

  function consumeRedirectToken() {
    if (!location.hash || location.hash.indexOf("access_token") < 0) return null;
    var p = new URLSearchParams(location.hash.slice(1));
    var t = p.get("access_token");
    if (!t) return null;
    STATE.token = t;
    STATE.tokenExpiry = Date.now() + (Number(p.get("expires_in") || 3600) * 1000);
    history.replaceState(null, "", location.pathname + location.search);
    return t;
  }

  /* ---------------------------------------------------------------- api */
  async function api(path, opts) {
    if (!STATE.token) throw new Error("Sign in with Google first.");
    if (!STATE.fnUrl) throw new Error("config.js has no function URL.");
    var o = opts || {};
    var res = await fetch(STATE.fnUrl + (path || ""), {
      method: o.method || "GET",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + STATE.token },
      body: o.body
    });
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok || body.error) {
      throw new Error((body.error || "HTTP " + res.status) + (body.detail ? " — " + String(body.detail).slice(0, 160) : ""));
    }
    return body;
  }

  async function loadAll() {
    var res = await api("");
    STATE.rows = {};
    (res.rows || []).forEach(function (r) {
      STATE.rows[r.msg_id] = {
        date: r.date, amount: r.amount === null ? null : Number(r.amount), type: r.type,
        merchant: r.merchant || "", category: r.category || "Other",
        account: r.account || "", method: r.method || "", manual: !!r.manual
      };
    });
    rebuildMonths();
  }

  async function patchRow(id, fields) {
    await api("", { method: "PATCH", body: JSON.stringify(Object.assign({ id: id }, fields)) });
  }

  /* One-time: hand the browser's existing client ID to our own database, so it can be
     baked into config.js and no device ever has to ask for it again. */
  async function reportClientId() {
    try {
      if (!STATE.clientId || !STATE.token) return;
      if (localStorage.getItem("expense_client_id_reported") === STATE.clientId) return;
      await api("?meta=client_id", { method: "POST", body: JSON.stringify({ clientId: STATE.clientId }) });
      localStorage.setItem("expense_client_id_reported", STATE.clientId);
    } catch (e) { /* never block sign-in on this */ }
  }

  /* ---------------------------------------------------------------- gmail */
  async function gmailGet(path) {
    if (!STATE.token) throw new Error("Sign in with Google first.");
    var res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      headers: { Authorization: "Bearer " + STATE.token }
    });
    if (res.status === 401) throw new Error("Google token expired — sign in again, then Sync.");
    if (!res.ok) throw new Error("Gmail API " + res.status + ": " + (await res.text()).slice(0, 180));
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
    var win = monthWindow(key), ids = [];
    for (var s = 0; s < EP.SOURCES.length; s++) {
      var src = EP.SOURCES[s][0], q = EP.SOURCES[s][1], pageToken = null, pages = 0;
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
        id: item.id, subject: headerValue(headers, "Subject"),
        date: new Date(Number(msg.internalDate || Date.now())).toISOString(),
        body: partBody(msg.payload)
      };
      var row = item.source === "HDFC FD" ? EP.extractFd(parsed, item.source) : EP.extract(parsed, item.source);
      if (row) rows.push(row);
    }, CONCURRENCY, function (d, t) { status("Reading messages… " + d + "/" + t); });
    return EP.dedupe(rows);
  }

  async function syncMonth(key) {
    if (STATE.syncing) return;
    STATE.syncing = true;
    var btn = $("syncBtn");
    btn.disabled = true; btn.textContent = "Syncing…";
    try {
      await ensureToken(true);
      var fresh = await fetchMonthFromGmail(key);
      var payload = fresh.filter(function (r) {
        var existing = STATE.rows[r.id];
        return !(existing && existing.manual);            // never overwrite a hand-edited row
      }).map(function (r) {
        return {
          id: r.id, date: r.date, amount: r.amount, type: r.type, merchant: r.merchant,
          category: r.category, account: r.account, method: r.method, ref: r.ref, subject: r.subject
        };
      });
      if (payload.length) {
        status("Saving " + payload.length + " transactions…");
        await api("", { method: "POST", body: JSON.stringify({ rows: payload }) });
      }
      await loadAll();
      CURRENT = CURRENT || key;
      ROWS = rowsFor(CURRENT);
      renderAll();
      status("Synced " + key + ": " + fresh.length + " transactions found, " + payload.length + " saved. Now on every device.", "ok");
    } catch (e) {
      status("Sync failed: " + e.message, "err");
    } finally {
      STATE.syncing = false;
      btn.disabled = false; btn.textContent = "Sync Gmail";
    }
  }

  async function syncAll() {
    if (STATE.syncing) return;
    STATE.syncing = true;
    var btn = $("syncAllBtn");
    btn.disabled = true; btn.textContent = "Syncing…";
    try {
      await ensureToken(true);
      var year = new Date().getFullYear();
      var nowMonth = new Date().getMonth() + 1;
      var total = 0, saved = 0, months = 0;
      for (var m = 1; m <= nowMonth; m++) {
        var key = year + "-" + String(m).padStart(2, "0");
        status("Reading " + key + "… (" + m + " of " + nowMonth + ")");
        var fresh;
        try {
          fresh = await fetchMonthFromGmail(key);
        } catch (e) {
          status("Stopped at " + key + ": " + e.message, "err");
          break;
        }
        total += fresh.length;
        months++;
        var payload = fresh.filter(function (r) {
          var existing = STATE.rows[r.id];
          return !(existing && existing.manual);
        }).map(function (r) {
          return {
            id: r.id, date: r.date, amount: r.amount, type: r.type, merchant: r.merchant,
            category: r.category, account: r.account, method: r.method, ref: r.ref, subject: r.subject
          };
        });
        if (payload.length) {
          status("Saving " + payload.length + " transactions from " + key + "…");
          await api("", { method: "POST", body: JSON.stringify({ rows: payload }) });
          saved += payload.length;
        }
      }
      await loadAll();
      CURRENT = CURRENT || latestMonth();
      ROWS = rowsFor(CURRENT);
      renderAll();
      status("Synced " + months + " months: " + total + " transactions found, " + saved + " saved. " +
        Object.keys(STATE.rows).length + " in the database.", "ok");
    } catch (e) {
      status("Sync failed: " + e.message, "err");
    } finally {
      STATE.syncing = false;
      btn.disabled = false; btn.textContent = "Sync year";
    }
  }

  /* ---------------------------------------------------------------- derived */
  function rowsFor(month) {
    return Object.keys(STATE.rows).map(function (id) {
      var r = STATE.rows[id];
      return {
        id: id, date: r.date, amount: r.amount, type: r.type, merchant: r.merchant,
        category: r.category, method: r.method, account: r.account, manual: !!r.manual
      };
    }).filter(function (r) { return r.date.slice(0, 7) === month; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  function rebuildMonths() {
    var months = {};
    Object.keys(STATE.rows).forEach(function (id) {
      var r = STATE.rows[id];
      var k = r.date.slice(0, 7);
      var m = months[k] || (months[k] = { total: 0, count: 0, blank: 0, credits: 0 });
      if (r.type === "Debit") { m.count++; if (r.amount === null) m.blank++; else m.total += r.amount; }
      else { m.credits += r.amount || 0; }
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
      b.onclick = function () { CURRENT = k; ROWS = rowsFor(CURRENT); renderAll(); };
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
    var keys = Object.keys(STATE.months).sort(), idx = keys.indexOf(CURRENT), delta = "";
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
    $("yearSub").textContent = count + " transactions across " + Object.keys(STATE.months).length + " months · stored in Supabase";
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
    var st = stats(), el = $("cats");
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
    var days = new Date(y, m, 0).getDate(), per = new Array(days).fill(0);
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
    var row = STATE.rows[id];
    if (!row) return;
    var before = { amount: row.amount, category: row.category, merchant: row.merchant, manual: row.manual };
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

    Object.assign(row, fields, { manual: true });
    rebuildMonths();
    ROWS = rowsFor(CURRENT);
    renderAll();
    try {
      await patchRow(id, fields);
      var f = $("f-" + id);
      if (f) { f.classList.add("on"); setTimeout(function () { f.classList.remove("on"); }, 1400); }
      status("Saved to the database — visible on every device.", "ok");
    } catch (e) {
      Object.assign(row, before);
      rebuildMonths();
      ROWS = rowsFor(CURRENT);
      renderAll();
      status("Could not save: " + e.message, "err");
    }
  }

  async function hideRow(id) {
    var row = STATE.rows[id];
    if (!row) return;
    var before = row.manual;
    row.manual = true;
    delete STATE.rows[id];
    rebuildMonths();
    ROWS = rowsFor(CURRENT);
    renderAll();
    try {
      await patchRow(id, { ignored: true });
      status("Row hidden. It stays out of the totals on every device.", "ok");
    } catch (e) {
      row.manual = before;
      STATE.rows[id] = row;
      rebuildMonths();
      ROWS = rowsFor(CURRENT);
      renderAll();
      status("Could not hide: " + e.message, "err");
    }
  }

  /* ---------------------------------------------------------------- flow */
  function showLogin() { $("login").classList.add("open"); $("app").classList.add("hidden"); }
  function showApp() {
    $("login").classList.remove("open");
    $("app").classList.remove("hidden");
    $("who").textContent = STATE.token ? "signed in · database synced" : "";
  }

  async function signIn() {
    try {
      await ensureToken(true);
      showApp();
      reportClientId();
      status("Signed in. Loading your transactions…");
      await loadAll();
      CURRENT = CURRENT || latestMonth();
      ROWS = rowsFor(CURRENT);
      renderAll();
      status(STATE.rows && Object.keys(STATE.rows).length
        ? "Signed in — " + Object.keys(STATE.rows).length + " transactions loaded."
        : "Signed in. No transactions yet — click Sync Gmail.", "ok");
    } catch (e) {
      status("Sign-in failed: " + e.message, "err");
    }
  }

  function openSetup(force) {
    $("setup").classList.add("open");
    $("clientIdInput").value = STATE.clientId || "";
    if (force) $("setupClose").style.display = "none";
  }

  async function init() {
    loadConfig();
    $("loginBtn").onclick = signIn;
    $("signOutBtn").onclick = function () { STATE.token = null; STATE.tokenExpiry = 0; showLogin(); };
    $("refreshBtn").onclick = async function () {
      try { await ensureToken(false); await loadAll(); ROWS = rowsFor(CURRENT || latestMonth()); renderAll(); status("Refreshed from the database.", "ok"); }
      catch (e) { status("Could not refresh: " + e.message, "err"); }
    };
    $("syncBtn").onclick = function () { syncMonth(CURRENT || latestMonth()); };
    $("syncAllBtn").onclick = syncAll;
    $("setupBtn").onclick = function () { openSetup(false); };
    $("setupBtnLogin").onclick = function () { openSetup(true); };
    $("setupClose").onclick = function () { $("setup").classList.remove("open"); };
    $("clientSave").onclick = function () {
      var v = $("clientIdInput").value.trim();
      if (!v) { status("Paste a client ID first.", "err"); return; }
      localStorage.setItem(LS.clientId, v);
      STATE.clientId = v;
      $("setup").classList.remove("open");
      status("Client ID saved. Click Sign in with Google.", "ok");
    };
    $("q").oninput = function (e) { filterQ = e.target.value.trim().toLowerCase(); renderTable(); };
    $("catFilter").onchange = function (e) { filterCat = e.target.value; renderTable(); };
    EP.CAT_NAMES.forEach(function (c) {
      var o = document.createElement("option"); o.value = c; o.textContent = c;
      $("catFilter").appendChild(o);
    });
    $("version").textContent = "v" + VERSION;

    await bootstrapClientId();
    var idLink = $("setupBtnLogin");
    if (idLink) idLink.style.display = STATE.clientId ? "none" : "";
    var redirected = consumeRedirectToken();
    var pending = localStorage.getItem(LS.pending);
    if (pending !== null) localStorage.removeItem(LS.pending);

    if (redirected) {
      showApp();
      loadAll().then(function () {
        CURRENT = CURRENT || latestMonth();
        ROWS = rowsFor(CURRENT);
        renderAll();
        if (pending) syncMonth(CURRENT);
        else status("Signed in — " + Object.keys(STATE.rows).length + " transactions loaded.", "ok");
      }).catch(function (e) { status("Could not load transactions: " + e.message, "err"); });
    } else if (!STATE.clientId) {
      showLogin(); openSetup(true);
      status("One-time setup: paste your Google OAuth client ID.", "");
    } else {
      showLogin();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
