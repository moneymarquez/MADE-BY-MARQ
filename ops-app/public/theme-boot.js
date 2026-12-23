/* Made by Marq ops: apply the saved Light / Dark override before first paint
 * (issue #105, DESIGN-IOS26 §1). Loaded synchronously from <head>; the CSP
 * allows only same-origin scripts, so this is a file instead of an inline
 * script. Auto (no saved value) leaves the attribute off and the CSS follows
 * prefers-color-scheme. */
(function () {
  try {
    var t = localStorage.getItem('mbm-theme');
    if (t === 'light' || t === 'dark') {
      document.documentElement.setAttribute('data-theme', t);
      var c = t === 'dark' ? '#06070A' : '#E6EEF9';
      var m = document.querySelectorAll('meta[name="theme-color"]');
      for (var i = 0; i < m.length; i++) m[i].setAttribute('content', c);
    }
  } catch (e) { /* storage blocked: stay on Auto */ }
})();
