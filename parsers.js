/* Parsers for Indian bank / UPI alert emails.
   Ported 1:1 from the Python tracker so both produce the same rows.
   Runs in the browser and in Node (module.exports) for testing. */
(function (root) {
  "use strict";

  var SOURCES = [
    ["HDFC UPI", 'from:(hdfcbank.bank.in) subject:("UPI txn")'],
    ["HDFC A/c", 'from:(hdfcbank.bank.in) subject:("Account update")'],
    ["HDFC Card", 'subject:("a payment was made using your credit card")'],
    ["SBI", 'from:(alerts.sbi.bank.in OR communications.sbi.co.in) (debited OR credited OR txn OR alert)'],
    ["YES", 'from:(yes.bank.in OR custcom.yes.bank.in) (debited OR credited OR "transaction alert")'],
    ["HDFC FD", 'from:(hdfcbank.bank.in) subject:("Fixed Deposit Advice")']
  ];

  var CATS = [
    ["Food & Dining", /swiggy|zomato|restaurant|cafe|coffee|domino|pizza|\bkfc\b|mcdonald|bakery|biryani|eatery|dhaba|tiffin|juice|\btea\b|smartq|canteen|\bbar\b|\bpub\b|food/i],
    ["Groceries", /bigbasket|blinkit|zepto|\bdmart\b|d-mart|reliance fresh|more retail|instamart|grocer|supermarket|kirana|jiomart|\bstores?\b|provision|pick n save|manjunatha|sri ganesh|general store/i],
    ["Transport", /\buber\b|\bola\b|rapido|irctc|railway|\bmetro\b|\bbmtc\b|\bksrtc\b|redbus|fastag|petrol|\bfuel\b|indian oil|bharat petroleum|\bhp pay\b|\bshell\b|\bcab\b/i],
    ["Shopping", /amazon|flipkart|myntra|ajio|meesho|nykaa|tata cliq|snapdeal|decathlon|croma|reliance digital|lifestyle|westside|\bzara\b|h&m|shoppers stop|google play|gift card/i],
    ["Bills & Utilities", /airtel|\bjio\b|vodafone|\bbsnl\b|electricity|bescom|tata power|adani electricity|indane|\bhp gas\b|broadband|act fiber|water bill|recharge|\bdth\b|\bcred\b|credit card bill/i],
    ["Rent & Housing", /\brent\b|landlord|society|maintenance|welfare association|owners association|nobroker|magicbricks|cowrks|wework|co-work/i],
    ["Entertainment", /netflix|spotify|prime video|hotstar|disney|bookmyshow|\bpvr\b|inox|youtube|\bsteam\b|sony liv|zee5|jiocinema/i],
    ["Health & Pharmacy", /pharmacy|apollo|medplus|\b1mg\b|netmeds|practo|hospital|clinic|diagnostic|pharmeasy|cult\.?fit|\bgym\b|medical/i],
    ["Education", /coursera|udemy|byju|unacademy|\bschool\b|college|university|tuition|exam fee|vedantu|physics wallah|upgrad/i],
    ["Travel", /makemytrip|goibibo|cleartrip|ixigo|yatra|airline|indigo|air india|spicejet|vistara|akasa|\boyo\b|airbnb|booking\.com/i],
    ["Investments", /zerodha|groww|upstox|indmoney|mutual fund|\biccl\b|\bsip\b|\bnps\b|\bppf\b|sukanya|\blic\b|insurance|smallcase|kuvera|etmoney|pension/i],
    ["Fees & Charges", /charges|\bfee\b|\bgst\b|penalty|late payment|convenience|surcharge|\bamc\b/i],
    ["Cash & ATM", /\batm\b|cash withdrawal/i],
    ["Transfers", /self|own account|sampreeth/i],
    ["Other", /./]
  ];

  var MERCHANT_OVERRIDES = { "banayantree": "Investments", "pamadi": "Investments" };

  var AMT = /(?:Rs\.?\s*|INR\s*|₹\s*)([\d,]+(?:\.\d{1,2})?)/i;
  var DEBIT_W = /\b(debited|deducted|spent|withdrawn|withdrew|paid|transferred|purchase[d]?)\b/i;
  var CREDIT_W = /\b(credited|received|refund(?:ed)?|reversed|deposited)\b/i;
  var NOISE = /(reward point|e-?statement|portfolio summary|monthly statement|transaction statement|holdings? statement|opening balance|closing balance|total points|nav as on)/i;
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'" };

  function unescapeEntities(s) {
    return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (m, code) {
      if (ENTITIES[code] !== undefined) return ENTITIES[code];
      if (code[0] === "#") {
        var n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return isNaN(n) ? m : String.fromCharCode(n);
      }
      return m;
    });
  }

  function textOf(h) {
    h = String(h || "");
    h = h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
    h = h.replace(/<br\s*\/?>/gi, "\n");
    h = h.replace(/<\/(p|div|tr|td|li|h\d|table)>/gi, "\n");
    h = h.replace(/<[^>]+>/g, " ");
    h = unescapeEntities(h);
    h = h.replace(/[ \t\u00a0]+/g, " ");
    return h.split("\n").map(function (l) { return l.trim(); }).filter(Boolean).join("\n");
  }

  function direction(txt) {
    var low = txt.toLowerCase();
    var d = DEBIT_W.exec(low), c = CREDIT_W.exec(low);
    if (d && c) return c.index < d.index ? "Credit" : "Debit";
    if (d) return "Debit";
    if (c) return "Credit";
    return null;
  }

  function cleanMerchant(v) {
    v = v.replace(/\s+/g, " ").replace(/^[ .\-\/*]+|[ .\-\/*]+$/g, "");
    v = v.replace(/\/\d{3,}$/, "").trim();
    v = v.replace(/\s+LIMI$/i, " LIMITED");
    v = v.replace(/\s+PVT$/i, " PRIVATE LIMITED");
    v = v.replace(/^[\*x]+\s*/, "");
    return v.replace(/^your\s+/i, "");
  }

  var MERCHANT_PATS = [
    /towards\s+VPA\s+\S+\s*\(([^)]+)\)/i,
    /\bto\s+VPA\s+\S+\s+([A-Z][A-Za-z .&']{2,50}?)\s+on\s+\d/i,
    /towards\s+VPA\s+([\w.\-@*]+)/i,
    /[Pp]aid\s+to\s+([\w.\-@*]+)/i,
    /[Tt]ransferred\s+to\s+(?:Mr\.?|Ms\.?|Mrs\.?)?\s*([A-Za-z][A-Za-z .']{2,50}?)\s*(?:\.|Avl|$)/i,
    /transfer\s+to\s+payee\s+([A-Z][A-Za-z0-9 &._\-]{2,60}?)\s+(?:via|on|using)\s/i,
    /transferred\s+(?:Rs\.?\s*[\d,\.]+\s+)?to\s+([^,\n\.]{3,60})/i,
    /towards\s+([A-Za-z0-9][^,\.\n]{2,60}?)(?:\s+with\s+UMRN|\s+on\s|$)/i,
    /\bat\s+([A-Za-z0-9][A-Za-z0-9 &._\-]{2,45}?)\s+on\s+\d/i,
    /\bto\s+([A-Z][A-Za-z0-9 &._\-]{2,45}?)\s+(?:on|via|from)\s/i,
    /\bfrom\s+([A-Z][A-Za-z0-9 &._\-]{2,45}?)\s+on\s/i
  ];

  function merchant(txt) {
    for (var i = 0; i < MERCHANT_PATS.length; i++) {
      var m = MERCHANT_PATS[i].exec(txt);
      if (m) {
        var v = cleanMerchant(m[m.length - 1]);
        if (v.length >= 3) return v.indexOf("@") >= 0 ? ("UPI " + v).slice(0, 60) : v.slice(0, 60);
      }
    }
    return "";
  }

  var ACCOUNT_PATS = [
    /[Aa]ccount ending\s+(\d{3,6})/, /Account Number\s+X*(\d{3,6})/,
    /[Cc]redit [Cc]ard ending\s+(\d{3,6})/, /A\/c No\.?\s*X*(\d{3,6})/,
    /[Aa]\/C\s*X*(\d{4,6})/, /from account\s+(\d{3,6})/,
    /account\s+X{0,6}(\d{4,6})\b/, /ending with\s+X*(\d{3,6})/,
    /\(ending\s+(\d{3,6})\)/, /[Ee]nding\s+(\d{3,6})/, /X{2,}(\d{4})\b/
  ];

  function account(txt) {
    for (var i = 0; i < ACCOUNT_PATS.length; i++) {
      var m = ACCOUNT_PATS[i].exec(txt);
      if (m) return m[1];
    }
    return "";
  }

  function ref(txt) {
    var m = /reference no\.?:?\s*([A-Za-z0-9]+)/i.exec(txt) || /UMRN\s*:?\s*([A-Za-z0-9]+)/i.exec(txt);
    return m ? m[1] : "";
  }

  var DATE_PATS = [
    [/on\s+(\d{1,2})-(\d{1,2})-(\d{2,4})\b/, "dmy"],
    [/on\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})/, "dMy"],
    [/on\s+(\d{1,2})\s+([A-Za-z]{3}),?\s+(\d{4})/, "dMy"],
    [/on\s+([A-Za-z]{3})\s+(\d{1,2}),?\s+(\d{4})/, "Mdy"]
  ];

  function iso(y, m, d) {
    if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }

  function bodyDate(txt, fallback) {
    for (var i = 0; i < DATE_PATS.length; i++) {
      var m = DATE_PATS[i][0].exec(txt), order = DATE_PATS[i][1];
      if (!m) continue;
      var out = null;
      if (order === "dmy") {
        var y = parseInt(m[3], 10);
        out = iso(y < 100 ? y + 2000 : y, parseInt(m[2], 10), parseInt(m[1], 10));
      } else if (order === "dMy") {
        var mo = MONTHS[m[2].toLowerCase()];
        out = iso(parseInt(m[3], 10), mo, parseInt(m[1], 10));
      } else {
        var mo2 = MONTHS[m[1].toLowerCase()];
        out = iso(parseInt(m[3], 10), mo2, parseInt(m[2], 10));
      }
      if (out) return out;
    }
    return fallback;
  }

  function categorise(merch) {
    var blob = String(merch || "").toLowerCase();
    if (!blob.trim()) return "Other";
    for (var k in MERCHANT_OVERRIDES) {
      if (blob.indexOf(k) >= 0) return MERCHANT_OVERRIDES[k];
    }
    if (blob.indexOf("upi ") === 0) return "Other";
    for (var i = 0; i < CATS.length; i++) {
      if (CATS[i][1].test(blob)) return CATS[i][0];
    }
    return "Other";
  }

  /* msg = {id, body, date (ISO), subject} */
  function extract(msg, source) {
    var flat = textOf(msg.body).replace(/\s+/g, " ");
    if (!flat || NOISE.test(flat)) return null;
    var m = AMT.exec(flat);
    if (!m) return null;
    var amount = parseFloat(m[1].replace(/,/g, ""));
    if (!isFinite(amount) || amount <= 0 || amount > 5000000) return null;
    var d = direction(flat);
    if (!d) return null;
    if (/otp|one[- ]time password|verification code/i.test(flat) && amount < 10) return null;
    var merch = merchant(flat);
    return {
      id: msg.id, date: bodyDate(flat, (msg.date || "").slice(0, 10)), amount: Math.round(amount * 100) / 100,
      type: d, merchant: merch, category: categorise(merch), account: account(flat),
      method: source, ref: ref(flat), subject: (msg.subject || "").slice(0, 120)
    };
  }

  function extractFd(msg, source) {
    var flat = textOf(msg.body).replace(/\s+/g, " ");
    if (!flat || !/successfully created|_FDBooking/i.test(flat)) return null;
    if (/renew/i.test(flat) && !/successfully created|_FDBooking/i.test(flat)) return null;
    var m = /under Account No\.?\s*([0-9Xx]+)/i.exec(flat);
    var acc = m ? m[1].replace(/\D/g, "").slice(-4) : "";
    return {
      id: msg.id, date: bodyDate(flat, (msg.date || "").slice(0, 10)), amount: null, type: "Debit",
      merchant: ("Fixed Deposit " + acc).trim(), category: "Investments", account: acc,
      method: source, ref: "", subject: (msg.subject || "").slice(0, 120)
    };
  }

  function dedupe(rows) {
    var sorted = rows.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (a.amount === null ? -1 : a.amount) - (b.amount === null ? -1 : b.amount);
    });
    var out = [], keymap = {};
    sorted.forEach(function (r) {
      var k = [r.date, r.amount, r.account, (r.merchant || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 18), r.type].join("|");
      if (keymap[k] && keymap[k].method !== r.method) return;
      keymap[k] = r;
      out.push(r);
    });
    return out;
  }

  var EP = {
    SOURCES: SOURCES,
    CAT_NAMES: CATS.map(function (c) { return c[0]; }),
    textOf: textOf, direction: direction, merchant: merchant, account: account, ref: ref,
    bodyDate: bodyDate, categorise: categorise, extract: extract, extractFd: extractFd, dedupe: dedupe
  };

  if (typeof module !== "undefined" && module.exports) module.exports = EP;
  root.EP = EP;
})(typeof window !== "undefined" ? window : globalThis);
