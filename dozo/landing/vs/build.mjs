// Writes the "Dozo vs X" pages from data.json: vs/<slug>/index.html and tr/vs/<slug>/index.html, their
// index (vs/index.html, tr/vs/index.html), the block of them in sitemap.xml and the home pages' one link
// to the index, under the plans (each between its marker comments). The Dozo scene on each page is
// read from the home page of the same language, so its markup has one copy. The output is committed;
// dozo/e2e/landing-vs.test.mjs fails when it is stale.
// Run: docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/r" -w /r node:24.24-slim node dozo/landing/vs/build.mjs
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eyes } from "../dragon.mjs";

const dir = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, dir), "utf8");
const site = "https://dozo.bot";
const repo = "https://github.com/SSilistre-dev/dozo";

export const data = JSON.parse(read("vs/data.json"));
export const rowKeys = ["where", "computer", "asks", "source", "selfHost", "price"];

const text = (value) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const attr = (value) => text(value).replaceAll('"', "&quot;").replaceAll("'", "&#x27;");

const months = {
  en: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
  tr: [
    "Ocak",
    "Şubat",
    "Mart",
    "Nisan",
    "Mayıs",
    "Haziran",
    "Temmuz",
    "Ağustos",
    "Eylül",
    "Ekim",
    "Kasım",
    "Aralık",
  ],
};
// The Turkish locative after a year follows how the year is read aloud: 2026'da, 2027'de, 2030'da.
const locative = (year) => {
  const ones = ["", "de", "de", "te", "te", "te", "da", "de", "de", "da"][year % 10];
  const tens = ["de", "da", "de", "da", "ta", "de", "da", "de", "de", "da"][
    Math.floor(year / 10) % 10
  ];
  return ones || (year % 100 ? tens : "de");
};
const date = (iso, lang) => {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day} ${months[lang][month - 1]} ${year}`;
};

const words = {
  en: {
    locale: "en_US",
    other: "tr_TR",
    title: (name) => `Dozo vs ${name}`,
    description: (name) =>
      `Dozo and ${name} side by side. Everything said about ${name} here comes from its own official pages, with the date it was checked.`,
    checked: (iso) => `Checked on ${date(iso, "en")}`,
    sources: "Sources",
    wrong: "Something wrong?",
    trademark: (name) => `${name} is a trademark of its owner.`,
    why: "Why Dozo",
    selfHostFree: "Self-host for free",
    more: "Other comparisons",
    all: "All comparisons",
    indexTitle: "Compare Dozo",
    indexHeading: "Compare",
    indexDescription:
      "Dozo side by side with other AI agents: where each runs, whose computer it uses and when it asks, from each product's own official pages.",
    // The home page's one link, to the index.
    compare: "Compare with other products",
    skip: "Skip to content",
    menu: "Main",
    theme: "Switch theme",
    signIn: "Sign in",
    download: "Download",
    top: "Dozo, back to top",
    footer: "Footer",
    links: ["Self-host", "GitHub", "Licence", "Privacy", "Terms", "Refunds"],
    credit: "Source available. Elastic License 2.0 and Apache-2.0",
    maker: "Made by ssilistre.dev",
  },
  tr: {
    locale: "tr_TR",
    other: "en_US",
    title: (name) => `Dozo vs ${name} karşılaştırması`,
    description: (name) =>
      `Dozo ile ${name} yan yana. Burada ${name} hakkında yazılan her şey kendi resmi sayfalarından alınmıştır ve kontrol tarihiyle verilir.`,
    checked: (iso) => `${date(iso, "tr")}'${locative(Number(iso.slice(0, 4)))} kontrol edildi`,
    sources: "Kaynaklar",
    wrong: "Yanlış bir bilgi mi var?",
    trademark: (name) => `${name}, sahibinin ticari markasıdır.`,
    why: "Neden Dozo",
    selfHostFree: "Kendi sunucunuza ücretsiz kurun",
    more: "Diğer karşılaştırmalar",
    all: "Tüm karşılaştırmalar",
    indexTitle: "Dozo'yu karşılaştırın",
    indexHeading: "Karşılaştır",
    indexDescription:
      "Dozo, diğer yapay zekâ ajanlarıyla yan yana: her birinin nerede çalıştığı, kimin bilgisayarını kullandığı ve ne zaman sorduğu, ürünlerin kendi resmi sayfalarından.",
    compare: "Diğer ürünlerle karşılaştırın",
    skip: "İçeriğe geç",
    menu: "Ana menü",
    theme: "Temayı değiştir",
    signIn: "Giriş yap",
    download: "İndirin",
    top: "Dozo, başa dön",
    footer: "Alt bilgi",
    links: ["Kendiniz barındırın", "GitHub", "Lisans", "Gizlilik", "Koşullar", "İade"],
    credit: "Kaynak kodu erişilebilir. Elastic License 2.0 ve Apache-2.0",
    maker: "ssilistre.dev tarafından yapıldı",
  },
};

// The logo is drawn once in the legal pages' markup (header, then footer); the comparison pages reuse it.
const [logo, footLogo] = read("privacy/index.html").match(/<svg class="dlogo"[\s\S]*?<\/svg>/g);
const moon =
  '<svg class="moon" viewBox="0 0 16 16"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"/></svg>';
const sun =
  '<svg class="sun" viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/></svg>';

// The maker's line: the face and the saying, the same two lines on every page in every language (not translated).
const saying =
  '<span class="agent"><span class="face" aria-hidden="true"><svg viewBox="6 9 52 46" width="18" height="16"><path fill-rule="evenodd" d="M35 10L45 10C52.35 10 57 14.65 57 22L57 26C57 44.82 47.82 54 29 54L19 54C11.65 54 7 49.35 7 42L7 38C7 19.18 16.18 10 35 10ZM21.6 25.22L42.04 22.71C45.93 22.23 48.7 24.39 49.17 28.28L49.37 29.87C49.97 34.73 47.27 38.19 42.4 38.78L21.96 41.29C18.07 41.77 15.3 39.61 14.83 35.72L14.63 34.13C14.03 29.27 16.73 25.81 21.6 25.22Z"/><g class="eyes"><circle cx="25.95" cy="32.74" r="3.2"/><circle cx="38.05" cy="31.26" r="3.2"/></g></svg><span class="dot"></span></span><span class="out"><span class="mthink" aria-hidden="true"></span><span class="ln kana" lang="ja" aria-hidden="true"><span>あらゆる知者の上に、なお知る者あり。</span></span><span class="ln" lang="tr"><span>Her ilmin üstünde daha iyi bilen vardır.</span></span></span></span>';
// A comparison page's address, or the index's without a slug.
const url = (lang, slug) =>
  `${site}${lang === "en" ? "" : `/${lang}`}/vs/${slug ? `${slug}/` : ""}`;
const shown = (href) => href.replace(/^https:\/\//, "").replace(/\/$/, "");

// The Dozo scene: two of the home page's ask cards ("It asks first"), as a still frame. The first is
// answered, as the page's script leaves it after Allow once: the seal and the card's own words for it.
// The second still asks, its buttons shown as the words they are, since nothing here would answer them.
const scenes = {};
function scene(lang) {
  if (scenes[lang]) return scenes[lang];
  const file = lang === "en" ? "index.html" : `${lang}/index.html`;
  const html = read(file);
  const list = html.match(
    /<ul class="ui asks" id="asks">([\s\S]*?)\n {4}<\/ul>\n {2}<\/section>/,
  )?.[1];
  const cards = list?.match(/<li class="aq"[^>]*>[\s\S]*?\n {6}<\/li>/g) ?? [];
  const card = (who) => cards.find((li) => li.includes(`<b>${who}</b>`));
  const [answered, asking] = [card("Hana"), card("Yuki")];
  if (!answered || !asking)
    throw new Error(
      `${file}: the ask cards of Hana and Yuki are not where vs/build.mjs reads them`,
    );
  const done = answered.match(/data-done="([^"]+)"/)[1];
  const seal = '<span class="hanko" aria-hidden="true"><span lang="ja">承認</span></span>';
  const still = (li, answer) =>
    li
      .replace(/^<li class="aq"[^>]*>/, answer ? '<li class="aq ok">' : '<li class="aq">')
      .replace(/ id="[^"]*"/g, "")
      .replace(/<div class="aqa">[\s\S]*?<\/div>/, (aqa) =>
        answer
          ? `<div class="aqa"><span class="done">${seal}${answer}</span></div>`
          : aqa.replace(
              /<button (class="[^"]*") type="button">([^<]*)<\/button>/g,
              "<span $1>$2</span>",
            ),
      )
      .replace(/\n {6}/g, "\n  ");
  const symbols = ["hana", "yuki"].map(
    (bot) => html.match(new RegExp(`<symbol id="a-${bot}"[\\s\\S]*?</symbol>`))[0],
  );
  scenes[lang] = {
    sprite: `<svg class="sprite" aria-hidden="true">${symbols.join("")}</svg>`,
    cards: `<ul class="ui asks vscene">\n  ${still(answered, done)}\n  ${still(asking)}\n</ul>\n`,
  };
  return scenes[lang];
}

// What every page here shares: the head, the header, the footer. `slug` is empty for the index.
function shell({ lang, slug, title, description, sprite = "", heading, main }) {
  const w = words[lang];
  const path = slug ? `${slug}/` : "";
  const up = (n) => "../".repeat(n);
  const depth = (slug ? 2 : 1) + (lang === "en" ? 0 : 1);
  const root = up(depth); // the site's root, where the shared files are
  const home = up(slug ? 2 : 1); // this language's home page
  const switcher =
    lang === "en"
      ? `<a class="link" href="./" lang="en" hreflang="en" aria-label="English" aria-current="page">EN</a><a class="link" href="${up(slug ? 2 : 1)}tr/vs/${path}" lang="tr" hreflang="tr" aria-label="Türkçe">TR</a>`
      : `<a class="link" href="${up(slug ? 3 : 2)}vs/${path}?lang=en" lang="en" hreflang="en" aria-label="English">EN</a><a class="link" href="./" lang="tr" hreflang="tr" aria-label="Türkçe" aria-current="page">TR</a>`;
  const [selfHost, github, licence, privacy, terms, refunds] = w.links;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${text(title)}</title>
<meta name="description" content="${attr(description)}">
<meta name="color-scheme" content="dark light">
<meta property="og:type" content="website">
<meta property="og:locale" content="${w.locale}">
<meta property="og:locale:alternate" content="${w.other}">
<meta property="og:title" content="${attr(title)}">
<meta property="og:description" content="${attr(description)}">
<meta property="og:url" content="${url(lang, slug)}">
<meta property="og:image" content="${site}/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${url(lang, slug)}">
<link rel="alternate" hreflang="en" href="${url("en", slug)}">
<link rel="alternate" hreflang="tr" href="${url("tr", slug)}">
<link rel="alternate" hreflang="x-default" href="${url("en", slug)}">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${root}landing.css">
<script src="${root}theme.js"></script>
</head>
<body class="home vsp">
${sprite}<a class="skip" href="#main">${w.skip}</a>

<header><div class="wrap top">
  <a class="lock" href="${home}"><span class="vh">Dozo</span>${logo}</a>
  <nav class="nav" aria-label="${w.menu}">
    <button class="tgl" id="theme" type="button" aria-label="${w.theme}">${moon}${sun}</button>
    <span class="langs">${switcher}</span>
    <a class="pill" href="${repo}" rel="noopener">GitHub</a>
    <a class="pill" href="https://app.dozo.bot/sign-in?lang=${lang}">${w.signIn}</a>
  </nav>
</div></header>

<main id="main">
<div class="wrap vhd">
  <span class="kj" aria-hidden="true" lang="ja">比較</span>
  <img class="vdrg" src="${root}dragon-head.svg" alt="" aria-hidden="true" width="360" height="160">
  ${eyes("dragon-head.svg", "vdrg")}
${heading}
</div>
${main(home)}
</main>

<footer><div class="wrap">
  <div class="fin">
    <span class="foot"><a class="lock" href="#main"><span class="vh">${w.top}</span>${footLogo}</a><span class="kana" lang="ja" aria-hidden="true">どうぞ</span></span>
    <nav aria-label="${w.footer}"><a class="link" href="${repo}/tree/main/dozo#readme" rel="noopener">${selfHost}</a><a class="link" href="${repo}" rel="noopener">${github}</a><a class="link" href="${repo}/blob/main/dozo/NOTICE" rel="noopener">${licence}</a><a class="link" href="${home}privacy/">${privacy}</a><a class="link" href="${home}terms/">${terms}</a><a class="link" href="${home}refunds/">${refunds}</a></nav>
  </div>
  <p class="credit">${w.credit}</p>
  <p class="maker">${saying}<a class="link sig" href="https://ssilistre.dev" rel="noopener" aria-label="${w.maker}"><span class="dot" aria-hidden="true"></span>ssilistre.dev</a></p>
</div></footer>
</body>
</html>
`;
}

function page(product, lang) {
  const w = words[lang];
  const { slug, name } = product;
  // Why Dozo: three reasons, each a strength with this product's own row on the same point beside it.
  const why = product.why
    .map(
      (reason) => `<li><h3>${text(reason.title[lang])}</h3><p>${text(reason.text[lang])}</p></li>`,
    )
    .join("");
  // Every row stays; they come in the product's order, where Dozo is strongest first.
  const rows = product.order
    .map((key) => product.rows.find((row) => row.key === key))
    .map(
      (row) =>
        `<tr><th scope="row">${text(data.labels[row.key][lang])}</th><td class="vd" data-col="Dozo">${text(data.dozo[row.key][lang])}</td><td class="vo" data-col="${attr(name)}">${text(row[lang])}</td></tr>`,
    )
    .join("\n");
  const sources = product.sources
    .map(
      (href) => `<li><a href="${attr(href)}" rel="noopener nofollow">${text(shown(href))}</a></li>`,
    )
    .join("");
  const others = data.products
    .filter((other) => other !== product)
    .map((other) => `<li><a href="../${other.slug}/">${text(other.name)}</a></li>`)
    .join("");
  const { sprite, cards } = scene(lang);
  return shell({
    lang,
    slug,
    title: w.title(name),
    description: w.description(name),
    sprite,
    heading: `  <h1>Dozo vs ${text(name)}</h1>
  <p class="lede">${text(product.pitch[lang])}</p>
  <p class="vsum">${text(product.summary[lang])}</p>`,
    main: (home) => `
<section class="pn r vwhy" aria-labelledby="why">
<div class="ptx"><h2 id="why">${w.why}</h2><ul class="vwl">${why}</ul></div>
${cards}</section>

<div class="wrap vtab">
<table class="vt">
<thead><tr><td></td><th class="vd" scope="col">Dozo</th><th class="vo" scope="col">${text(name)}</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</div>

<div class="wrap vfine">
<p>${w.checked(product.checked)}</p>
<h2>${w.sources}</h2>
<ul>${sources}</ul>
<p>${w.wrong} <a href="mailto:${data.contact}">${data.contact}</a></p>
<p>${text(w.trademark(name))}</p>
</div>

<section class="wrap vmore" aria-labelledby="more">
<h2 id="more">${w.more}</h2>
<ul>${others}<li><a href="../">${w.all}</a></li></ul>
<div class="vgo"><a class="pill lg ink" href="${home}#get">${w.download}</a><a class="tx" href="${repo}/tree/main/dozo#readme" rel="noopener">${w.selfHostFree}</a></div>
</section>`,
  });
}

function index(lang) {
  const w = words[lang];
  const items = data.products
    .map(
      (product) =>
        `<li><a href="${product.slug}/">${text(product.name)}</a><p>${text(product.pitch[lang])}</p></li>`,
    )
    .join("\n");
  return shell({
    lang,
    slug: "",
    title: w.indexTitle,
    description: w.indexDescription,
    heading: `  <h1>${w.indexHeading}</h1>`,
    main: () => `
<div class="wrap">
<ul class="vlist">
${items}
</ul>
</div>`,
  });
}

// Replaces what lies between a start and an end marker line of a hand-kept file.
function between(file, start, end, body) {
  const source = read(file);
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (from === -1 || to < from)
    throw new Error(`${file}: markers "${start}" and "${end}" not found`);
  return source.slice(0, from + start.length) + body + source.slice(to);
}

function home(lang) {
  return `\n    <p class="cmp"><a href="vs/">${words[lang].compare}</a></p>\n`;
}

function sitemap() {
  const entry = (lang, slug) => `  <url>
    <loc>${url(lang, slug)}</loc>
    <xhtml:link rel="alternate" hreflang="en" href="${url("en", slug)}"/>
    <xhtml:link rel="alternate" hreflang="tr" href="${url("tr", slug)}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${url("en", slug)}"/>
  </url>
`;
  return `\n${["", ...data.products.map(({ slug }) => slug)].map((slug) => entry("en", slug) + entry("tr", slug)).join("")}  `;
}

// Every file this script owns, by its path under dozo/landing/, with the content it should have.
export function render() {
  const out = new Map();
  out.set("vs/index.html", index("en"));
  out.set("tr/vs/index.html", index("tr"));
  for (const product of data.products) {
    out.set(`vs/${product.slug}/index.html`, page(product, "en"));
    out.set(`tr/vs/${product.slug}/index.html`, page(product, "tr"));
  }
  for (const [lang, file] of [
    ["en", "index.html"],
    ["tr", "tr/index.html"],
  ])
    out.set(
      file,
      between(file, "<!-- compare: written by vs/build.mjs -->", "<!-- /compare -->", home(lang)),
    );
  out.set(
    "sitemap.xml",
    between("sitemap.xml", "<!-- vs: written by vs/build.mjs -->", "<!-- /vs -->", sitemap()),
  );
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const slugs = new Set(data.products.map((product) => product.slug));
  for (const root of ["vs/", "tr/vs/"]) {
    mkdirSync(new URL(root, dir), { recursive: true });
    for (const entry of readdirSync(new URL(root, dir), { withFileTypes: true }))
      if (entry.isDirectory() && !slugs.has(entry.name))
        rmSync(new URL(`${root}${entry.name}/`, dir), { recursive: true });
  }
  for (const [path, html] of render()) {
    mkdirSync(new URL(".", new URL(path, dir)), { recursive: true });
    writeFileSync(new URL(path, dir), html);
  }
}
