// The appearance chosen in Settings → Account (D84), applied before the first paint so a dark page never flashes
// white. A file, not inline: the Content-Security-Policy allows scripts from Tagmonia only.
try {
  const t = localStorage.getItem("tagmonia.theme");
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
} catch (_e) {
  // Storage blocked: follow the system.
}
