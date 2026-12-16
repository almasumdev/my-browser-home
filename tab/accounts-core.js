// Google accounts data layer: storage, normalising and the account chooser scan.
// No top-level DOM access, so the new tab page and the side panel can both load it.
// Needs accounts-services.js (MAIL_STORAGE_KEY) loaded first.
var pendingMailImageRequests = {};

async function getMailShortcuts() {
    return await new Promise(function (resolve) {
        chrome.storage.local.get(MAIL_STORAGE_KEY, function (result) {
            if (result && result[MAIL_STORAGE_KEY] !== undefined) {
                resolve(result[MAIL_STORAGE_KEY]);
                return;
            }
            try {
                var raw = localStorage.getItem(MAIL_STORAGE_KEY);
                resolve(raw ? JSON.parse(raw) : []);
            } catch (e) {
                resolve([]);
            }
        });
    }) || [];
}

async function setMailShortcuts(val) {
    await new Promise(function (resolve) {
        var next = {};
        next[MAIL_STORAGE_KEY] = val;
        chrome.storage.local.set(next, function () {
            try { localStorage.setItem(MAIL_STORAGE_KEY, JSON.stringify(val)); } catch (e) {}
            resolve();
        });
    });
}

function isRenderableMailImageUrl(image) {
    if (!image) return false;

    if (
        image.indexOf("data:") === 0 ||
        image.indexOf("blob:") === 0 ||
        image.indexOf("chrome-extension://") === 0 ||
        image.indexOf("/") === 0
    ) {
        return true;
    }

    return false;
}

function isRemoteMailImageUrl(image) {
    if (!image) return false;

    try {
        var parsed = new URL(image);
        return parsed.protocol === "https:" && /(^|\.)googleusercontent\.com$/i.test(parsed.hostname);
    } catch (e) {
        return false;
    }
}

function mailBlobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onloadend = function () {
            resolve(typeof reader.result === "string" ? reader.result : "");
        };
        reader.onerror = function () {
            reject(new Error("Failed to read mail image blob"));
        };
        reader.readAsDataURL(blob);
    });
}

function fetchMailImageDataUrl(image) {
    if (!isRemoteMailImageUrl(image)) return Promise.resolve("");
    if (pendingMailImageRequests[image]) return pendingMailImageRequests[image];

    pendingMailImageRequests[image] = fetch(image, { cache: "force-cache" })
        .then(function (response) {
            if (!response.ok) throw new Error("Failed to fetch mail image");
            return response.blob();
        })
        .then(mailBlobToDataUrl)
        .catch(function () {
            return "";
        })
        .then(function (result) {
            delete pendingMailImageRequests[image];
            return result;
        }, function (error) {
            delete pendingMailImageRequests[image];
            throw error;
        });

    return pendingMailImageRequests[image];
}

async function normalizeMailShortcut(mail) {
    if (!mail || typeof mail !== "object") return mail;

    var next = Object.assign({}, mail);
    var image = typeof next.image === "string" ? next.image.trim() : "";

    if (!image || isRenderableMailImageUrl(image)) {
        next.image = image;
        return { item: next, changed: image !== (mail.image || "") };
    }

    if (!isRemoteMailImageUrl(image)) {
        next.image = "";
        return { item: next, changed: true };
    }

    var dataUrl = await fetchMailImageDataUrl(image);
    next.image = dataUrl || "";
    return { item: next, changed: next.image !== image };
}

async function normalizeMailShortcuts(mails) {
    var items = Array.isArray(mails) ? mails : [];
    var changed = false;
    var normalized = [];

    for (var i = 0; i < items.length; i++) {
        var result = await normalizeMailShortcut(items[i]);
        normalized.push(result.item);
        if (result.changed) changed = true;
    }

    return { items: normalized, changed: changed };
}

// True when an account chooser row is signed out or its session expired. Google marks
// those rows with a ".lrLKwc" child ("Signed out"). Class names change, so a leaf
// element whose whole text is one of the known labels counts too.
var SIGNED_OUT_LABEL = /^(signed out|session expired|sign in again|verify it['’]s you)$/i;
function isSignedOutRow(el) {
    if (!el || typeof el.querySelector !== "function") return false;
    if (el.querySelector(".lrLKwc")) return true;
    if (typeof el.querySelectorAll !== "function") return false;
    var all = el.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
        var node = all[i];
        if (node.children && node.children.length > 0) continue;
        if (SIGNED_OUT_LABEL.test(String(node.textContent || "").trim())) return true;
    }
    return false;
}

// Reads the Google account chooser page and saves what it finds. Signed out and
// expired accounts are left out. Existing accounts keep the order the user gave
// them (with name and picture refreshed); new ones go at the end. Nothing is saved
// unless at least one account row is found.
// Resolves to { status, accounts }:
//   "ok"    accounts is the saved list (empty when every listed account is signed out)
//   "none"  the page showed no accounts, storage is untouched, accounts is the stored list
//   "error" the request or parsing failed, storage is untouched, accounts is the stored list
async function scanAccounts() {
    try {
        const response = await fetch("https://accounts.google.com/AccountChooser?continue=https://mail.google.com");
        if (!response.ok) throw new Error("Account chooser request failed");
        const htmlText = await response.text();
        const parser = new DOMParser();
        // The page has a <base href>, which the extension CSP (base-uri 'none') reports as a violation.
        const doc = parser.parseFromString(htmlText.replace(/<base\b[^>]*>/gi, ""), 'text/html');

        const elements = doc.querySelectorAll('.VV3oRb.YZVTmd.SmR8');

        // Rows that look like an account but are signed out or expired. They are dropped from
        // the list, but they prove the page was parsed, so an all signed out page empties it.
        let signedOutRows = 0;

        const result = Array.from(elements).map(el => {
            const nameEl = el.querySelector('.pGzURd');
            const emailEl = el.querySelector('.yAlK0b');
            const imgEl = el.querySelector('img');

            if (nameEl && emailEl && imgEl) {
                if (isSignedOutRow(el)) {
                    signedOutRows++;
                    return null;
                }
                return {
                    name: nameEl.textContent.trim(),
                    email: emailEl.getAttribute('data-email') || emailEl.textContent.trim(),
                    image: imgEl.getAttribute('src')
                };
            }
            return null;
        }).filter(Boolean);

        var existing = await getMailShortcuts();
        if (!Array.isArray(existing)) existing = [];

        if (result.length === 0) {
            if (signedOutRows === 0) {
                return { status: "none", accounts: existing };
            }
            // Accounts are listed but none is signed in: clear the stale stored list.
            await setMailShortcuts([]);
            return { status: "ok", accounts: [] };
        }

        // Preserve user-reordered list: existing accounts keep their order,
        // newly discovered ones append at the end.
        var byEmail = {};
        for (var ri = 0; ri < result.length; ri++) byEmail[result[ri].email] = result[ri];
        var merged = [];
        var seen = {};
        for (var ei = 0; ei < existing.length; ei++) {
            var em = existing[ei] && existing[ei].email;
            if (em && byEmail[em]) {
                // Refresh name/image from latest scan but keep position
                merged.push(byEmail[em]);
                seen[em] = true;
            }
        }
        for (var ri2 = 0; ri2 < result.length; ri2++) {
            if (!seen[result[ri2].email]) merged.push(result[ri2]);
        }
        var normalized = await normalizeMailShortcuts(merged);
        await setMailShortcuts(normalized.items);
        return { status: "ok", accounts: normalized.items };
    } catch (err) {
        var stored = [];
        try {
            stored = await getMailShortcuts();
        } catch (e) {}
        return { status: "error", accounts: Array.isArray(stored) ? stored : [] };
    }
}
