// Runs as a classic script in <head> so the theme is applied before the
// stylesheet paints. A module would be deferred and flash the wrong colours.
// Dark is the default; only an explicit "light" choice overrides it.
(() => {
  const KEY = "agentList.theme";
  let stored = null;
  try {
    stored = localStorage.getItem(KEY);
  } catch {
    // Access can throw in private modes; the default below still applies.
  }
  document.documentElement.dataset.theme = stored === "light" ? "light" : "dark";
})();
