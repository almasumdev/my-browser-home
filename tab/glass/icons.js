/*
 * Glass icons. Inline SVG, no icon font.
 *
 * Icon paths come from lucide-static v1.91.0 (https://lucide.dev), copied unchanged
 * from the package's icons/*.svg files. Lucide is licensed under the ISC licence:
 *
 *   Copyright (c) 2026 Lucide Icons and Contributors
 *   Permission to use, copy, modify, and/or distribute this software for any purpose
 *   with or without fee is hereby granted, provided that the above copyright notice
 *   and this permission notice appear in all copies.
 *   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 *   WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
 *   AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 *   INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 *   OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 *   TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 *   THIS SOFTWARE.
 *
 * Every icon is a 24 x 24 grid drawn with a 2 px round stroke in currentColor.
 *
 * gIcon(name, size) returns a new SVGElement (aria-hidden). An unknown name returns
 * an empty svg of the same size, so a typo never breaks a screen.
 * Globals only. No DOM access when this file loads.
 */

var G_ICON_DATA = {
  'bookmark': [['path',{'d':'M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z'}]],
  'folder': [['path',{'d':'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'}]],
  'chevron-down': [['path',{'d':'m6 9 6 6 6-6'}]],
  'chevron-right': [['path',{'d':'m9 18 6-6-6-6'}]],
  'chevron-left': [['path',{'d':'m15 18-6-6 6-6'}]],
  'plus': [['path',{'d':'M5 12h14'}],['path',{'d':'M12 5v14'}]],
  'x': [['path',{'d':'M18 6 6 18'}],['path',{'d':'m6 6 12 12'}]],
  'external-link': [['path',{'d':'M15 3h6v6'}],['path',{'d':'M10 14 21 3'}],['path',{'d':'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'}]],
  'pencil': [['path',{'d':'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'}],['path',{'d':'m15 5 4 4'}]],
  'trash-2': [['path',{'d':'M10 11v6'}],['path',{'d':'M14 11v6'}],['path',{'d':'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6'}],['path',{'d':'M3 6h18'}],['path',{'d':'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'}]],
  'undo-2': [['path',{'d':'M9 14 4 9l5-5'}],['path',{'d':'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11'}]],
  'check': [['path',{'d':'M20 6 9 17l-5-5'}]],
  'cloud': [['path',{'d':'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9'}]],
  'cloud-off': [['path',{'d':'M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057'}],['path',{'d':'M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78'}],['path',{'d':'m2 2 20 20'}]],
  'refresh-cw': [['path',{'d':'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'}],['path',{'d':'M21 3v5h-5'}],['path',{'d':'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'}],['path',{'d':'M8 16H3v5'}]],
  'loader': [['path',{'d':'M12 2v4'}],['path',{'d':'m16.2 7.8 2.9-2.9'}],['path',{'d':'M18 12h4'}],['path',{'d':'m16.2 16.2 2.9 2.9'}],['path',{'d':'M12 18v4'}],['path',{'d':'m4.9 19.1 2.9-2.9'}],['path',{'d':'M2 12h4'}],['path',{'d':'m4.9 4.9 2.9 2.9'}]],
  'log-out': [['path',{'d':'m16 17 5-5-5-5'}],['path',{'d':'M21 12H9'}],['path',{'d':'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4'}]],
  'arrow-left-right': [['path',{'d':'M8 3 4 7l4 4'}],['path',{'d':'M4 7h16'}],['path',{'d':'m16 21 4-4-4-4'}],['path',{'d':'M20 17H4'}]],
  'image': [['rect',{'width':'18','height':'18','x':'3','y':'3','rx':'2','ry':'2'}],['circle',{'cx':'9','cy':'9','r':'2'}],['path',{'d':'m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'}]],
  'settings': [['path',{'d':'M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915'}],['circle',{'cx':'12','cy':'12','r':'3'}]],
  'search': [['path',{'d':'m21 21-4.34-4.34'}],['circle',{'cx':'11','cy':'11','r':'8'}]],
  'more-horizontal': [['circle',{'cx':'12','cy':'12','r':'1'}],['circle',{'cx':'19','cy':'12','r':'1'}],['circle',{'cx':'5','cy':'12','r':'1'}]],
  'more-vertical': [['circle',{'cx':'12','cy':'12','r':'1'}],['circle',{'cx':'12','cy':'5','r':'1'}],['circle',{'cx':'12','cy':'19','r':'1'}]],
  'grip-vertical': [['circle',{'cx':'9','cy':'12','r':'1'}],['circle',{'cx':'9','cy':'5','r':'1'}],['circle',{'cx':'9','cy':'19','r':'1'}],['circle',{'cx':'15','cy':'12','r':'1'}],['circle',{'cx':'15','cy':'5','r':'1'}],['circle',{'cx':'15','cy':'19','r':'1'}]],
  'circle-alert': [['circle',{'cx':'12','cy':'12','r':'10'}],['line',{'x1':'12','x2':'12','y1':'8','y2':'12'}],['line',{'x1':'12','x2':'12.01','y1':'16','y2':'16'}]],
  'user-plus': [['path',{'d':'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],['circle',{'cx':'9','cy':'7','r':'4'}],['line',{'x1':'19','x2':'19','y1':'8','y2':'14'}],['line',{'x1':'22','x2':'16','y1':'11','y2':'11'}]],
  'link': [['path',{'d':'m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13'}],['path',{'d':'m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11'}],['path',{'d':'m9 15 6-6'}]],
  'user': [['path',{'d':'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2'}],['circle',{'cx':'12','cy':'7','r':'4'}]]

};

var G_SVG_NS = 'http://www.w3.org/2000/svg';

function gIcon(name, size) {
  var px = size || 18;
  var svg = document.createElementNS(G_SVG_NS, 'svg');
  svg.setAttribute('class', 'g-ico');
  svg.setAttribute('width', String(px));
  svg.setAttribute('height', String(px));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  var parts = G_ICON_DATA[name];
  if (!parts) return svg;
  for (var i = 0; i < parts.length; i++) {
    var node = document.createElementNS(G_SVG_NS, parts[i][0]);
    var attrs = parts[i][1];
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) node.setAttribute(key, attrs[key]);
    }
    svg.appendChild(node);
  }
  return svg;
}
