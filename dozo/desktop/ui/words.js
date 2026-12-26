// The words of the app's own pages in the app's language (src/words.rs). A page is written in
// English; this puts each element's text and labels in the other language where it has them.
const { lang, words } = await window.__TAURI_INTERNALS__
  .invoke("words")
  .catch(() => ({ lang: "en", words: {} }));

/// `english` in the app's language, its `{name}`s filled in from `values`.
export const t = (english, values = {}) =>
  (words[english] ?? english).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);

export { lang };

document.documentElement.lang = lang;
for (const node of document.querySelectorAll("title, body *")) {
  if (node.childElementCount === 0 && node.textContent.trim())
    node.textContent = t(node.textContent.trim());
  for (const name of ["placeholder", "aria-label", "alt"])
    if (node.hasAttribute(name)) node.setAttribute(name, t(node.getAttribute(name)));
}
