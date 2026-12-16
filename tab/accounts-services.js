// Google accounts constants and pure helpers. No DOM, no chrome.* calls, no work at load time.
// Loaded by the new tab page, the side panel and the service worker (importScripts).
//
// Service links are hardcoded Google URLs behind the account chooser, with only the email added
// (encoded).

var MAIL_STORAGE_KEY = "mailShortcuts";

var ACV_ADD_ACCOUNT_URL = "https://accounts.google.com/v3/signin/identifier?continue=https://www.google.com?hl=en-US&ec=GAlA8wE&hl=en&flowName=GlifWebSignIn&flowEntry=AddSession";

var ACV_SERVICE_ICON_OVERRIDES = {
  docs: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAV1BMVEUAAABAgP9DhvVBhvRChfRChfQZZ9FAivRDhfQZZ9JBhvRDhfNChfT///9ChfRChfVChfRChPNDhPRAgO9ChfRChPRAhvJChfRChfVBhfVChfVDhfRAgP9O/W5MAAAAHXRSTlMABGO73/9vGM//v2vv/9fbo4NbEOOzKNN7w/NzCOs5sLwAAAC5SURBVHgB7dS3FUJBFAPRhc8avPf0Xycxkd4ZPGgK0M2U3CfW63eDHKgkVm051hAKoxwFmDDOcQAJXRxgwiQOMCHHASAAQAscQAIAtMABIhBACxgAAgO0AAEgQEALAAACALTAASZwQAkcEAIHmJDvzIABAwYeD0wDGfhSgGfAgL/IgL/IgL/oJgO/AYgMGDBgwIABA7yZBOb5rhYSWOa7Wklgvcl3tE26Xcu4fU2Beofjic2fL+kDc1fZmn1XbYcA1AAAAABJRU5ErkJggg==",
  sheets: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAWlBMVEUAAABAv0A0p1I0qFMzqFM0qFMXgTc1qlU0qFMYgDg0qFM0p1M0qFP///+Z06k0qFM0qFM0p1M1p1Q1qFQwr1A0qVM1qFMzplM0qFM0qFM0p1I0qFMzqVJAn2C6RdwUAAAAHnRSTlMABGO73/9vGM//v2vv///X26ODWxDjsyjTe8PzcwhvOvRjAAAAv0lEQVR4Ae3TQQIBQQxE0YYUBQAA978my9lNpAWof4G3+uUTU51ur2+OUGINhuaLQWFkzhgTxuaNMaHnB2LCxA/EBHsMILIBIhsgsgEiGyCyASIbILIBIhsgsgEiGyCyASIbILIBIhsg0gC/YJUJECBAwLOBqTMB3w5Yo9n03swaCRBQD2g0AfrgUwEBOllAOAECBAgQIECAv3krsLCqlq3AyqpatwKbrVW0K+3thxbuMCiOOsfT2SIdLtfygakbsF6H8/pufmQAAAAASUVORK5CYII="
};

var ACV_SERVICES = [
  { key: "gmail", title: "Gmail", targetUrl: "https://mail.google.com" },
  { key: "drive", title: "Drive", targetUrl: "https://drive.google.com/drive/my-drive" },
  { key: "meet", title: "Meet", targetUrl: "https://meet.google.com" },
  { key: "docs", title: "Docs", targetUrl: "https://docs.google.com/document/u/0/" },
  { key: "sheets", title: "Sheets", targetUrl: "https://docs.google.com/spreadsheets/u/0/" },
  { key: "gemini", title: "Gemini", targetUrl: "https://gemini.google.com/app" },
  { key: "cloud", title: "Cloud", targetUrl: "https://console.cloud.google.com/" }
];

function acvInitials(name, email) {
  var source = (name || email || "?").trim();
  var parts = source.split(/\s+/).filter(Boolean);
  var initials = parts.length > 1
    ? (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase()
    : source.slice(0, 2).toUpperCase();
  return initials || "?";
}

// The link of one service for one account, behind the account chooser. svc is an ACV_SERVICES entry.
function acvServiceUrl(email, svc) {
  return "https://accounts.google.com/AccountChooser?Email=" + encodeURIComponent(email) + "&continue=" + svc.targetUrl;
}
