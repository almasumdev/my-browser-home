var activeThemeUrl = null;

function setBodyBackground(url) {
  document.body.style.backgroundImage = "url('" + url + "')";
  document.body.style.backgroundRepeat = 'no-repeat';
  document.body.style.backgroundPosition = 'center center';
  document.body.style.backgroundAttachment = 'fixed';
  document.body.style.backgroundSize = 'cover';
}

function applyBrightnessClass(brightness) {
  if (brightness < 128) {
    document.body.classList.add("light-text");
    document.body.classList.remove("dark-text");
  } else {
    document.body.classList.add("dark-text");
    document.body.classList.remove("light-text");
  }
}

async function applyTheme(url, options) {
  if (!url || !getThemeByUrl(url)) return;
  options = options || {};
  var persist = options.persist === true;

  if (activeThemeUrl === url && !persist) {
    return;
  }

  // Check preloaded cache first — no network if already cached
  if (cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl) {
    setBodyBackground(cachedTheme.dataUrl);
    applyBrightnessClass(cachedTheme.brightness);
  } else {
    setBodyBackground(getThemePreviewUrl(url));

    try {
      var result = await downloadAndCache(url);
      setBodyBackground(result.dataUrl);
      applyBrightnessClass(result.brightness);
      renderThemeOptions();
    } catch (e) {
      reportThemeIssue(url, "Theme image unavailable");
      document.body.classList.add("dark-text");
      document.body.classList.remove("light-text");
    }
  }

  activeThemeUrl = url;

  if (!persist) return;

  await persistThemeChoice(url);
}

function renderThemeOptions() {
  var container = document.getElementById("theme-options");
  container.innerHTML = '';
  themes.forEach(function (theme) {
    var img = document.createElement("img");
    img.dataset.themeUrl = theme.url;
    img.src = getThemePreviewUrl(theme.url);
    img.alt = theme.name;
    img.className = "theme-thumb";
    img.title = theme.name;
    img.onclick = function () { applyTheme(theme.url, { persist: true }); };
    container.appendChild(img);
    ensureThemePreview(theme.url, img);
  });
}

document.addEventListener("DOMContentLoaded", async function () {
  await preloadCache();
  var saved = await syncGet("customBg");
  if (saved && getThemeByUrl(saved)) {
    await applyTheme(saved);
  } else {
    document.body.classList.add("dark-text");
  }
  renderThemeOptions();

  document.getElementById("open-theme-panel").addEventListener("click", function () {
    document.getElementById("theme-panel").classList.add("open");
  });

  document.querySelector(".close-theme-panel").addEventListener("click", function () {
    document.getElementById("theme-panel").classList.remove("open");
  });
});

window.addEventListener("syncdataloaded", async function (event) {
  var detail = event && event.detail ? event.detail : null;
  if (detail && Array.isArray(detail.structuralKeys) && detail.structuralKeys.indexOf("customBg") === -1) {
    return;
  }

  var saved = await syncGet("customBg");
  if (saved) await applyTheme(saved);
});
