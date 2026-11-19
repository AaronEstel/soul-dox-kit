// Sets the theme before the page paints. The reader's choice (auto, light or dark, kept in this browser) decides;
// "auto" follows the system and changes with it. The stylesheet only ever sees data-theme="light" or "dark" on
// <html>, so each theme's colors are written once. Loaded in <head>, ahead of the stylesheet's first paint.
'use strict';
(function () {
  var dark = window.matchMedia('(prefers-color-scheme: dark)');
  function choice() {
    try { var v = JSON.parse(localStorage.getItem('souldox.theme')); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; }
  }
  function apply() {
    var mode = choice(), theme = mode === 'auto' ? (dark.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = theme;
    // the browser's own chrome (the phone's status bar, the installed app's title bar) matches the page
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) { metas[i].removeAttribute('media'); metas[i].setAttribute('content', theme === 'dark' ? '#0d0d0d' : '#f9f9f7'); }
    return mode;
  }
  // ?theme=light|dark|auto in the address sets it (bookmarks, screenshots)
  var asked = new URLSearchParams(location.search).get('theme');
  if (asked === 'light' || asked === 'dark' || asked === 'auto') { try { localStorage.setItem('souldox.theme', JSON.stringify(asked)); } catch (e) {} }
  apply();
  dark.addEventListener('change', apply);
  window.souldoxTheme = { apply: apply, choice: choice };
})();
