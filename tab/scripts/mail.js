const mailDropdownBtn = document.getElementById("mail-dropdown-btn");
const mailDropdown = document.getElementById("mail-dropdown");
const mailDropdownList = document.getElementById("mail-dropdown-list");
const mailDropdownHeader = document.querySelector(".mail-dropdown-header");
const MAIL_SERVICE_ICON_OVERRIDES = {
    docs: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAV1BMVEUAAABAgP9DhvVBhvRChfRChfQZZ9FAivRDhfQZZ9JBhvRDhfNChfT///9ChfRChfVChfRChPNDhPRAgO9ChfRChPRAhvJChfRChfVBhfVChfVDhfRAgP9O/W5MAAAAHXRSTlMABGO73/9vGM//v2vv/9fbo4NbEOOzKNN7w/NzCOs5sLwAAAC5SURBVHgB7dS3FUJBFAPRhc8avPf0Xycxkd4ZPGgK0M2U3CfW63eDHKgkVm051hAKoxwFmDDOcQAJXRxgwiQOMCHHASAAQAscQAIAtMABIhBACxgAAgO0AAEgQEALAAACALTAASZwQAkcEAIHmJDvzIABAwYeD0wDGfhSgGfAgL/IgL/IgL/oJgO/AYgMGDBgwIABA7yZBOb5rhYSWOa7Wklgvcl3tE26Xcu4fU2Beofjic2fL+kDc1fZmn1XbYcA1AAAAABJRU5ErkJggg==",
    sheets: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAWlBMVEUAAABAv0A0p1I0qFMzqFM0qFMXgTc1qlU0qFMYgDg0qFM0p1M0qFP///+Z06k0qFM0qFM0p1M1p1Q1qFQwr1A0qVM1qFMzplM0qFM0qFM0p1I0qFMzqVJAn2C6RdwUAAAAHnRSTlMABGO73/9vGM//v2vv///X26ODWxDjsyjTe8PzcwhvOvRjAAAAv0lEQVR4Ae3TQQIBQQxE0YYUBQAA978my9lNpAWof4G3+uUTU51ur2+OUGINhuaLQWFkzhgTxuaNMaHnB2LCxA/EBHsMILIBIhsgsgEiGyCyASIbILIBIhsgsgEiGyCyASIbILIBIhsg0gC/YJUJECBAwLOBqTMB3w5Yo9n03swaCRBQD2g0AfrgUwEBOllAOAECBAgQIECAv3krsLCqlq3AyqpatwKbrVW0K+3thxbuMCiOOsfT2SIdLtfygakbsF6H8/pufmQAAAAASUVORK5CYII="
};

function closeDropdown() {
    mailDropdown.classList.remove("open");
    mailDropdownBtn.classList.remove("active");
}

mailDropdownBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeSyncDropdown();
    if (typeof closeBookmarkDropdown === "function") closeBookmarkDropdown();
    const isOpen = mailDropdown.classList.toggle("open");
    mailDropdownBtn.classList.toggle("active", isOpen);
});

document.addEventListener("click", (e) => {
    if (!mailDropdown.contains(e.target) && !mailDropdownBtn.contains(e.target)) {
        closeDropdown();
    }
});

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mailDropdown.classList.contains("open")) {
        closeDropdown();
    }
});

async function renderMailList() {
    const normalized = await normalizeMailShortcuts(await getMailShortcuts());
    const mails = normalized.items;
    if (normalized.changed) {
        await setMailShortcuts(mails);
    }
    mailDropdownList.innerHTML = "";
    mails.forEach(function (m, idx) { addMailItem(m, idx); });
}

function buildMailServiceIconSrc(serviceKey, url) {
    if (MAIL_SERVICE_ICON_OVERRIDES[serviceKey]) return MAIL_SERVICE_ICON_OVERRIDES[serviceKey];
    return "/_favicon/?pageUrl=" + encodeURIComponent(url) + "&size=32";
}

function createServiceLink(serviceKey, href, title, targetUrl) {
    const link = document.createElement("a");
    link.className = "service-link service-link-" + serviceKey;
    link.href = href;
    link.title = title;
    link.target = "_blank";
    link.rel = "noreferrer noopener";
    link.setAttribute("aria-label", title);

    const img = document.createElement("img");
    img.className = "service-icon-image service-icon-" + serviceKey;
    img.src = buildMailServiceIconSrc(serviceKey, targetUrl);
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    link.appendChild(img);

    return link;
}

function getMailServiceDefinitions(prefix) {
    return [
        { key: "gmail", title: "Gmail", targetUrl: "https://mail.google.com" },
        { key: "drive", title: "Drive", targetUrl: "https://drive.google.com/drive/my-drive" },
        { key: "meet", title: "Meet", targetUrl: "https://meet.google.com" },
        { key: "docs", title: "Docs", targetUrl: "https://docs.google.com/document/u/0/" },
        { key: "sheets", title: "Sheets", targetUrl: "https://docs.google.com/spreadsheets/u/0/" },
        { key: "gemini", title: "Gemini", targetUrl: "https://gemini.google.com/app" },
        { key: "cloud", title: "Cloud", targetUrl: "https://console.cloud.google.com/" }
    ].map(function (service) {
        return {
            key: service.key,
            title: service.title,
            targetUrl: service.targetUrl,
            href: prefix + service.targetUrl
        };
    });
}

function createAccountAvatar(name, email, image) {
    var trimmedImage = typeof image === "string" ? image.trim() : "";
    if (isRenderableMailImageUrl(trimmedImage)) {
        const avatar = document.createElement("img");
        avatar.className = "account-avatar account-avatar-image";
        avatar.src = trimmedImage;
        avatar.alt = name;
        return avatar;
    }

    const fallback = document.createElement("div");
    fallback.className = "account-avatar account-avatar-fallback";
    var source = (name || email || "?").trim();
    var parts = source.split(/\s+/).filter(Boolean);
    var initials = parts.length > 1
        ? (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase()
        : source.slice(0, 2).toUpperCase();
    fallback.textContent = initials || "?";
    fallback.setAttribute("aria-label", name || email || "Mail account");
    return fallback;
}

function addMailItem({ email, name, image }, idx) {
    const li = document.createElement("li");
    li.className = "mail-account-card";
    li.draggable = true;
    li.dataset.email = email;
    li.dataset.idx = idx;

    const avatar = createAccountAvatar(name, email, image);

    const info = document.createElement("div");
    info.className = "account-info";

    const nameEl = document.createElement("div");
    nameEl.className = "account-name";
    nameEl.textContent = name;

    const emailEl = document.createElement("div");
    emailEl.className = "account-email";
    emailEl.textContent = email;

    const services = document.createElement("div");
    services.className = "account-services";

    const prefix = `https://accounts.google.com/AccountChooser?Email=${encodeURIComponent(email)}&continue=`;
    const serviceLinks = getMailServiceDefinitions(prefix);
    serviceLinks.forEach(function (service) {
        services.appendChild(createServiceLink(service.key, service.href, service.title, service.targetUrl));
    });

    info.appendChild(nameEl);
    info.appendChild(emailEl);

    li.appendChild(avatar);
    li.appendChild(info);
    li.appendChild(services);
    wireMailDragReorder(li, idx);
    mailDropdownList.appendChild(li);
}

// === Drag-reorder for mail list ===
function wireMailDragReorder(li, idx) {
    li.addEventListener("dragstart", function (e) {
        // Don't initiate drag from interactive children (links, buttons)
        if (e.target && e.target.closest && e.target.closest("a,button")) {
            e.preventDefault();
            return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "mail:" + idx);
        li.classList.add("dragging");
    });
    li.addEventListener("dragend", function () {
        li.classList.remove("dragging");
        var all = mailDropdownList.querySelectorAll(".mail-account-card");
        for (var i = 0; i < all.length; i++) {
            all[i].classList.remove("drag-over-top", "drag-over-bottom");
        }
    });
    li.addEventListener("dragover", function (e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (li.classList.contains("dragging")) return;
        var rect = li.getBoundingClientRect();
        var midY = rect.top + rect.height / 2;
        li.classList.toggle("drag-over-top", e.clientY < midY);
        li.classList.toggle("drag-over-bottom", e.clientY >= midY);
    });
    li.addEventListener("dragleave", function () {
        li.classList.remove("drag-over-top", "drag-over-bottom");
    });
    li.addEventListener("drop", async function (e) {
        e.preventDefault();
        e.stopPropagation();
        var data = e.dataTransfer.getData("text/plain") || "";
        if (data.indexOf("mail:") !== 0) return;
        var fromIdx = parseInt(data.split(":")[1], 10);
        if (isNaN(fromIdx) || fromIdx === idx) {
            li.classList.remove("drag-over-top", "drag-over-bottom");
            return;
        }
        var rect = li.getBoundingClientRect();
        var dropAfter = e.clientY >= rect.top + rect.height / 2;
        var toIdx = dropAfter ? idx + 1 : idx;
        if (fromIdx < toIdx) toIdx--;

        var mails = await getMailShortcuts();
        if (!Array.isArray(mails) || fromIdx < 0 || fromIdx >= mails.length) return;
        var moved = mails.splice(fromIdx, 1)[0];
        mails.splice(toIdx, 0, moved);
        await setMailShortcuts(mails);
        await renderMailList();
    });
}

async function scanAccountChooserPageAndSave() {
    var scan = await scanAccounts();
    if (scan.status === "ok") await renderMailList();
}

if (mailDropdownHeader) {
    var refreshBtn = document.createElement("button");
    refreshBtn.className = "mail-add-account";
    refreshBtn.title = "Scan for accounts";
    refreshBtn.innerHTML = '<span class="add-account-icon"><i class="fas fa-sync-alt"></i></span>';
    refreshBtn.addEventListener("click", function () {
        scanAccountChooserPageAndSave();
    });
    mailDropdownHeader.appendChild(refreshBtn);

    var addBtn = document.createElement("button");
    addBtn.className = "mail-add-account";
    addBtn.innerHTML = '<span class="add-account-icon"><i class="fas fa-plus"></i></span>';
    addBtn.addEventListener("click", function () {
        window.open(
            "https://accounts.google.com/v3/signin/identifier?continue=https://www.google.com?hl=en-US&ec=GAlA8wE&hl=en&flowName=GlifWebSignIn&flowEntry=AddSession",
            "_blank"
        );
    });
    mailDropdownHeader.appendChild(addBtn);
}

renderMailList();

// Auto-scan once per browser session (sessionStorage resets on browser close)
if (!sessionStorage.getItem("_mail_scanned")) {
    sessionStorage.setItem("_mail_scanned", "1");
    scanAccountChooserPageAndSave();
}
