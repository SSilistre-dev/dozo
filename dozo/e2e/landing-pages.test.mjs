// The landing site is hand-kept HTML, one copy per language (dozo/landing/ and dozo/landing/<lang>/),
// with no build step. This holds each language to the English pages' structure: the same tags,
// attributes, link targets and text slots, differing only in the words.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const dir = new URL("../landing/", import.meta.url);
const site = "https://dozo.bot";
const read = (path) => readFileSync(new URL(path, dir), "utf8");
// A language directory is a two-letter one with its own 404 page; vs/ (the comparison pages) is not.
const languages = readdirSync(dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^[a-z]{2}$/.test(entry.name))
  .filter((entry) => existsSync(new URL(`${entry.name}/404.html`, dir)))
  .map((entry) => entry.name);
const pathOf = (lang) => (lang === "en" ? "/" : `/${lang}/`);

// Attributes that hold words: each page must have them, filled in, but the value is its own.
// The home page's script shows only words the page carries in these (landing.js has none of its own).
const worded = new Set([
  "aria-label",
  ...["data-mac", "data-win", "data-linux", "data-ios", "data-phone", "data-copied"],
  ...["data-done", "data-denied", "data-timer", "data-yuki", "data-kumo", "data-back"],
  ...["data-checked", "data-to", "data-paused", "data-was", "data-on"],
]);
const wordedMeta = /^(description|og:title|og:description|og:locale|og:locale:alternate|og:url)$/;
const token =
  /<!--[\s\S]*?-->|<\/([a-z][\w-]*)>|<([a-z!][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|[^<]+/gi;

// A link resolved against its page. A page links to its own language's pages (home, privacy, terms),
// so outside the language switcher the language directory is dropped before comparing.
// The language a link to the app or the English switcher link carries (`lang=`) is this page's own,
// so it is dropped here and checked below. No other link may carry one.
function address(value, file, lang, switcher) {
  const href = new URL(value, new URL(file, site + "/")).href;
  let url = switcher && href.endsWith("?lang=en") ? href.slice(0, -"?lang=en".length) : href;
  if (!switcher && href.startsWith("https://app.dozo.bot/")) {
    const app = new URL(href);
    if (app.searchParams.get("lang") === lang) app.searchParams.delete("lang");
    url = app.href;
  }
  const own = site + pathOf(lang);
  return switcher || !url.startsWith(own) ? url : `${site}/${url.slice(own.length)}`;
}

function parse(file, lang) {
  const html = read(file);
  const tags = [];
  const shape = [];
  let seen = 0;
  for (const match of html.matchAll(token)) {
    seen += match[0].length;
    const [text, closing, name, rawAttrs] = match;
    if (closing) shape.push(`/${closing}`);
    else if (name) {
      const attrs = Object.fromEntries(
        [...rawAttrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, key, value = ""]) => [
          key,
          value,
        ]),
      );
      tags.push({ name, attrs });
      const meta = wordedMeta.test(attrs.name ?? attrs.property ?? "");
      const canonical = attrs.rel === "canonical";
      const kept = Object.entries(attrs)
        // Which language the page is (its lang, the current switcher link) is checked further down.
        .filter(([key]) => key !== "aria-current" && !(name === "html" && key === "lang"))
        .filter(([key]) => !(meta && key === "content") && !(canonical && key === "href"))
        .map(
          ([key, value]) =>
            `${key}=${worded.has(key) ? (value.trim() ? "(words)" : "") : key === "href" || key === "src" ? address(value, file, lang, "hreflang" in attrs) : value}`,
        );
      shape.push([name, ...kept].join(" "));
    } else if (text.trim() && !text.startsWith("<!--")) shape.push("#text");
  }
  assert.equal(
    seen,
    html.length,
    `${file}: markup the test cannot read (use double-quoted attributes)`,
  );
  return { tags, shape };
}

// Reports the first line that differs, not two whole pages.
function sameShape(actual, expected, file) {
  const at = expected.findIndex((line, index) => line !== actual[index]);
  const where = at === -1 && actual.length > expected.length ? expected.length : at;
  assert.equal(
    where,
    -1,
    `${file} differs from the English page at:\n  ${actual[where]}\nEnglish has:\n  ${expected[where]}`,
  );
}

const find = (page, name, where) =>
  page.tags.filter((tag) => tag.name === name && where(tag.attrs));
// Every language has the same pages: the landing page and, each in its own directory, the legal pages.
const pages = ["", "privacy/", "terms/", "refunds/", "delete-account/", "support/"];
const english = Object.fromEntries(
  ["404.html", ...pages.map((page) => `${page}index.html`)].map((file) => [
    file,
    parse(file, "en"),
  ]),
);

test("there is at least one translated landing page", () => {
  assert.ok(languages.includes("tr"));
});

for (const lang of ["en", ...languages]) {
  const prefix = lang === "en" ? "" : `${lang}/`;

  test(`${lang}: same structure as the English pages`, () => {
    for (const [file, page] of Object.entries(english))
      sameShape(parse(prefix + file, lang).shape, page.shape, prefix + file);
  });

  test(`${lang}: names its language and links every other one`, () => {
    assert.equal(find(parse(`${prefix}404.html`, lang), "html", () => true)[0].attrs.lang, lang);
    for (const path of pages) {
      const file = `${prefix}${path}index.html`;
      const page = parse(file, lang);
      const at = (code) => site + pathOf(code) + path;
      assert.equal(find(page, "html", () => true)[0].attrs.lang, lang, file);

      const alternates = Object.fromEntries(
        find(page, "link", (a) => a.rel === "alternate").map((tag) => [
          tag.attrs.hreflang,
          tag.attrs.href,
        ]),
      );
      const expected = Object.fromEntries(["en", ...languages].map((code) => [code, at(code)]));
      assert.deepEqual(alternates, { ...expected, "x-default": at("en") }, file);
      assert.equal(find(page, "link", (a) => a.rel === "canonical")[0].attrs.href, at(lang), file);
      if (!path) {
        assert.equal(find(page, "meta", (a) => a.property === "og:url")[0].attrs.content, at(lang));
        assert.match(
          find(page, "meta", (a) => a.property === "og:locale")[0].attrs.content,
          new RegExp(`^${lang}_`),
        );
      }

      const switcher = find(page, "a", (a) => "hreflang" in a);
      assert.deepEqual(
        switcher.map((tag) => [
          tag.attrs.hreflang,
          tag.attrs.lang,
          new URL(tag.attrs.href, at(lang)).href,
        ]),
        // The English link says the choice, so the server stops sending this visitor to their language.
        ["en", ...languages].map((code) => [
          code,
          code,
          at(code) + (code === "en" && lang !== "en" ? "?lang=en" : ""),
        ]),
        file,
      );
      // The app opens in the language of the page that linked it, and names no plan: none is sold.
      for (const link of find(page, "a", (a) => a.href?.startsWith("https://app.dozo.bot/"))) {
        assert.match(
          link.attrs.href,
          new RegExp(`^https://app\\.dozo\\.bot/sign-(in|up)\\?lang=${lang}$`),
          file,
        );
      }
      assert.deepEqual(
        switcher.filter((tag) => "aria-current" in tag.attrs).map((tag) => tag.attrs.hreflang),
        [lang],
        file,
      );
    }
  });
}

// The plan cards are written by hand on each page; the code that charges and limits them is the source.
test("every language shows the plans the code offers, and links sign-up only where one is sold", () => {
  const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const billing = source("packages/contracts/src/billing/billing.ts");
  const plans = source("packages/contracts/src/dozo-plans.ts");
  const sizes = source("dozo/deploy/compose.deploy.yml").match(
    /RAKAZO_COMPUTER_SIZES:-([^}]*)\}/,
  )[1];
  const hourly = Number(
    billing.match(/SANDBOX_HOURLY_COST_MICROS = ([\d_]+);/)[1].replaceAll("_", ""),
  );
  const tier = (id) => billing.match(new RegExp(`\\b${id}: \\{([^}]*)\\}`))[1];
  const number = (terms, key) => Number(terms.match(new RegExp(`${key}: (\\d+)`))[1]);
  const terms = (name) => plans.match(new RegExp(`const ${name} = \\{([^}]*)\\}`))[1];
  const space = (name) => {
    const [, size, unit] = terms(name).match(/sharedSpaceBytes: (\d+) \* (1024 \* )?MB/);
    return unit ? `${size} GB` : `${size} MB`;
  };
  // How many computers a plan allows one person: the first line of a paid card, and Free has none.
  const computers = (name) => Number(terms(name).match(/computers: (\d+)/)[1]);
  const list = (name) =>
    plans.match(new RegExp(`${name}: readonly ByokTier\\[\\] = \\[([^\\]]*)\\]`))[1];
  const onSale = list("DOZO_PLANS_ON_SALE");
  // Only Premium is offered, so the page has no card for Premium Plus.
  assert.equal(list("DOZO_PLANS_OFFERED"), '"pro"');
  assert.doesNotMatch(terms("premium"), /monthlyPriceCents/, "Premium keeps upstream's price");
  // Monthly only: no page shows a yearly price.
  assert.match(terms("premium"), /annualPriceCents: null,/, "Premium has no yearly price");
  const premium = tier("pro");
  const [, cpus, memory] = sizes.match(
    new RegExp(`\\b${premium.match(/computerSize: "(\w+)"/)[1]}=(\\d+):(\\d+)`),
  );
  const expected = {
    month: number(premium, "monthlyPriceCents") / 100,
    computers: computers("premium"),
    facts: [
      `${cpus} vCPU`,
      `${memory} GB RAM`,
      String((number(premium, "computerAllowanceCents") * 10_000) / hourly),
      space("premium"),
    ],
    sold: onSale.includes('"pro"'),
  };
  for (const lang of ["en", ...languages]) {
    const file = `${lang === "en" ? "" : `${lang}/`}index.html`;
    const html = read(file);
    assert.doesNotMatch(html, /Premium Plus/, file);
    const cards = html.match(/<article class="tier[^"]*">.*?<\/article>/g);
    assert.equal(cards.length, 2, `${file}: Free and Premium`);
    const [free, paid] = cards;
    assert.match(free, new RegExp(`href="https://app\\.dozo\\.bot/sign-up\\?lang=${lang}"`), file);
    assert.ok(free.includes(space("free")), file);
    // Free has no hosted computer: its card names no size.
    assert.equal(computers("free"), 0);
    assert.doesNotMatch(free, /vCPU/, file);
    const prices = paid
      .match(/<p class="price">.*?<\/p>/)[0]
      .match(/\d+/g)
      .map(Number);
    assert.deepEqual(prices, [expected.month], file);
    // The card's first line names the number of computers the plan allows.
    assert.equal(
      Number(paid.match(/<ul><li>[^<]*?\b(\d+) /)?.[1]),
      expected.computers,
      `${file}: computers`,
    );
    for (const fact of expected.facts) assert.ok(paid.includes(fact), `${file}: ${fact}`);
    // Not on sale: the title says so in plain text beside an unstamped grey seal, and nothing links;
    // sold, it links sign-up.
    if (expected.sold)
      assert.match(paid, /<a class="pill sm" href="https:\/\/app\.dozo\.bot\/sign-up/, file);
    else {
      assert.doesNotMatch(
        paid,
        /<a\b|<button\b/,
        `${file}: a plan that is not sold has no link or button`,
      );
      assert.match(
        paid,
        /^<article class="tier soon"><h3>Premium <span class="cs">[^<]+<\/span><\/h3>/,
        file,
      );
      assert.ok(paid.includes('<span class="seal" aria-hidden="true" lang="ja">近日</span>'), file);
    }
  }
});

// Under the cards stay a line on the model connection, running Dozo yourself and the comparisons; when
// computer time counts, the licence and the unsigned builds wait behind a closed Details.
test("under the plan cards, two short lines show and the three notes are behind a closed Details", () => {
  const selfHost = "https://github.com/SSilistre-dev/dozo/tree/main/dozo#readme";
  for (const lang of ["en", ...languages]) {
    const file = `${lang === "en" ? "" : `${lang}/`}index.html`;
    const html = read(file);
    const plans = html.slice(
      html.indexOf('id="plans"'),
      html.indexOf("</section>", html.indexOf('id="plans"')),
    );
    const under = plans.slice(
      plans.indexOf("</article>\n    </div>") + "</article>\n    </div>".length,
    );
    const details = under.match(
      /<details class="pdet"><summary>[^<]+<\/summary>((?:<p>[^<]+<\/p>)*)<\/details>/,
    );
    assert.ok(details, `${file}: a closed Details with a short summary`);
    const notes = [...details[1].matchAll(/<p>([^<]+)<\/p>/g)].map(([, note]) => note);
    assert.equal(notes.length, 3, `${file}: computer time, licence, unsigned builds`);
    assert.match(notes[0], /\b10\b.*\b100\b/, `${file}: when computer time counts`);
    assert.match(notes[1], /Elastic License 2\.0.*Apache-2\.0/, `${file}: the licence`);
    assert.match(notes[2], /Windows.*Linux/, `${file}: the unsigned builds`);
    const shown = under.replace(details[0], "").replace(/<!--[\s\S]*?-->/g, "");
    assert.deepEqual(
      [...shown.matchAll(/<p class="([^"]+)">/g)].map(([, cls]) => cls),
      ["fine", "selfh", "cmp"],
      `${file}: what shows under the cards`,
    );
    const own = shown.match(/<p class="selfh">.*?<\/p>/)[0];
    assert.deepEqual(
      [...own.matchAll(/href="([^"]+)"/g)].map(([, href]) => href),
      ["#get", selfHost],
      file,
    );
  }
});

// The home page is the scenes page: one hero window that opens on an ask, the capability panels,
// the plans, one closing button. What the page it replaced had must not come back.
test("every home page has one primary action, a readable hero scene and none of the old page", () => {
  const js = read("landing.js");
  const css = read("landing.css");
  // The hero's web app link shows on a phone only.
  assert.match(css, /\n\.web\{display:none\}\n/, "landing.css: the web app link is hidden");
  assert.match(
    css,
    /@media \(max-width:639px\)\{[^@]*\n \.self,#get\{display:none\}\n \.web\{display:block\}\n/,
    "landing.css: the web app link shows on a phone",
  );
  // Every word the script shows comes from the page, so each language's page carries its own.
  assert.doesNotMatch(
    js,
    /(textContent|innerHTML) = ["'`][^"'`<]/,
    "landing.js: a word of its own",
  );
  for (const lang of ["en", ...languages]) {
    const file = `${lang === "en" ? "" : `${lang}/`}index.html`;
    const html = read(file);
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    assert.match(
      html,
      /<script src="(\.\.\/)?landing\.js" defer><\/script>/,
      `${file}: landing.js is deferred`,
    );
    // One primary action, Download, in the hero and at the close; two hosted sign-ups, the hero's
    // text link that only a phone shows (it cannot install the download) and Free's.
    const big = [...main.matchAll(/<a class="pill lg([^"]*)" href="([^"]*)"[^>]*>/g)];
    assert.deepEqual(
      big.map(([, cls]) => cls),
      [" ink dl", " ink dl"],
      `${file}: the two Download buttons only`,
    );
    for (const [tag, , href] of big) {
      assert.equal(href, "https://github.com/SSilistre-dev/dozo/releases/latest", file);
      assert.match(tag, / data-dl /, file);
    }
    assert.equal(
      (main.match(/href="https:\/\/app\.dozo\.bot\/sign-up/g) ?? []).length,
      2,
      `${file}: two sign-ups`,
    );
    assert.deepEqual(
      [...main.matchAll(/<a class="([^"]*)" href="https:\/\/app\.dozo\.bot\/sign-up/g)].map(
        ([, cls]) => cls,
      ),
      ["tx web", "pill sm"],
      `${file}: the hero's text link, then Free's button`,
    );
    // The fixed release assets and the App Store listing, once each, under the hero.
    for (const asset of [
      "Dozo-macOS.dmg",
      "Dozo-Windows-x64-setup.exe",
      "Dozo-Linux-x86_64.AppImage",
    ])
      assert.equal(
        main.split(`releases/latest/download/${asset}"`).length - 1,
        1,
        `${file}: ${asset}`,
      );
    assert.match(
      main,
      /<a class="pill xs ios" href="https:\/\/apps\.apple\.com\/app\/dozo-bot\/id6837702832" rel="noopener" data-os="ios" data-peek><span class="peek" aria-hidden="true">/,
      file,
    );
    // The hero is real text and real buttons: nothing in it is hidden from assistive technology.
    const hero = main.slice(
      main.indexOf('<section class="win"'),
      main.indexOf("</section>", main.indexOf('<section class="win"')),
    );
    assert.match(hero, /^<section class="win" id="demo" aria-label="[^"]+"/, file);
    assert.doesNotMatch(
      hero,
      /\binert\b|<div[^>]*aria-hidden|<section[^>]*aria-hidden|<ol[^>]*aria-hidden/,
      `${file}: hero hidden`,
    );
    for (const id of ["approve", "deny", "pause"])
      assert.match(hero, new RegExp(`<button [^>]*id="${id}"`), `${file}: ${id}`);
    assert.match(
      hero,
      /<p class="vh" role="status"|<p class="result" id="result" tabindex="-1" hidden>/,
      file,
    );
    assert.match(html, /<p class="vh" role="status" id="announce"><\/p>/, file);
    // The avatars are drawn from the page's own symbols, so they show without the script.
    for (const bot of ["sora", "kumo", "hana", "taro", "yuki", "mochi"])
      assert.ok(html.includes(`<symbol id="a-${bot}" viewBox="0 0 64 64">`), `${file}: ${bot}`);
    // The big kanji are decoration.
    for (const [tag] of main.matchAll(/<span class="kj"[^>]*>/g))
      assert.match(tag, /aria-hidden="true"/, file);
    // The dragon is one shared image per place, never drawn into the page; only its open eyes are
    // (landing-dragon.test.mjs holds them to the generator).
    for (const name of ["hero", "head", "plans"])
      assert.match(
        main,
        new RegExp(`<img class="drg drg-\\w" src="(\\.\\./)?dragon-${name}\\.svg" alt=""`),
        `${file}: ${name}`,
      );
    assert.doesNotMatch(
      main.replace(
        /<svg class="drg drg-[dm] deye"[^>]*><g [^>]*><g class="eyes">(<circle [^>]*\/>){2}<\/g><\/g><\/svg>/g,
        "",
      ),
      /<path class="dbody|<svg class="drg/,
      `${file}: dragon drawn inline`,
    );
    // Not the old page: its feature grid, its row of OS pills, its framed self-pressing demo, the
    // "Compare." heading and pills, the boxed self-host card, the scripted symbols and the wave.
    for (const [old, what] of [
      [/class="does/, "the six-item feature grid"],
      [/class="oses|class="pill sm dlb|class="pill dlb/, "the OS pill rows"],
      [/class="frame-app|id="hero"/, "the framed demo"],
      [/class="compare|id="vh"/, "the Compare heading and pills"],
      [/class="self"/, "the Self-hosted card"],
      [
        /id="sym"|class="wave"|class="scales"/,
        "the script-filled symbols, the wave, the old dragon",
      ],
      [/Team Computer<\/span>|Screen<\/span><span>Files/, "the invented computer tabs"],
    ])
      assert.doesNotMatch(html, old, `${file}: ${what}`);
  }
});

// The server remembers a language with one cookie. It may only ever write or act on a language
// that has pages here, and may only send a visitor to that language's own directory.
test("the server remembers only the languages the site has", () => {
  const conf = readFileSync(new URL("../deploy/site.nginx.conf", import.meta.url), "utf8");
  const cookies = [...conf.matchAll(/"dozo_lang=([^;"]*);([^"]*)"/g)];
  assert.deepEqual(cookies.map(([, code]) => code).sort(), ["en", ...languages].sort());
  for (const [, , flags] of cookies)
    assert.equal(flags, " Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax");
  const home = conf.match(/map "\$cookie_dozo_lang \$arg_lang" \$dozo_lang_home \{([^}]*)\}/)[1];
  assert.deepEqual(
    [...home.matchAll(/^\s*"(\S*) " "([^"]*)";$/gm)].map(([, code, target]) => [code, target]),
    languages.map((code) => [code, pathOf(code)]),
  );
  assert.match(conf, /if \(\$dozo_lang_home\) \{ return 302 \$dozo_lang_home; \}/);
  assert.equal([...conf.matchAll(/return 302/g)].length, 1);
  for (const lang of ["en", ...languages]) {
    assert.match(
      read(`${lang === "en" ? "" : `${lang}/`}privacy/index.html`),
      /sets one cookie|tek bir çerez/,
    );
  }
});

// Every page follows the theme the visitor picked on the one before: theme.js, the one copy of the
// theme logic, runs in <head> (before the first paint) on each page, and each page has its button.
const htmlFiles = (sub = "") =>
  readdirSync(new URL(sub, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? htmlFiles(`${sub}${entry.name}/`)
      : entry.name.endsWith(".html")
        ? [`${sub}${entry.name}`]
        : [],
  );

test("every page applies the theme before it paints and has the theme button", () => {
  const files = htmlFiles();
  assert.ok(files.length >= 10, files.join(" "));
  for (const file of files) {
    const html = read(file);
    const head = html.slice(0, html.indexOf("</head>"));
    const scripts = [...head.matchAll(/<script([^>]*)><\/script>/g)].map(([, attrs]) => attrs);
    const theme = scripts.find((attrs) => /src="[^"]*theme\.js"/.test(attrs));
    assert.ok(theme, `${file}: no theme.js in <head>`);
    assert.doesNotMatch(theme, /\b(defer|async|type=)/, `${file}: theme.js must run before paint`);
    const src = theme.match(/src="([^"]*)"/)[1];
    assert.equal(new URL(src, new URL(file, `${site}/`)).href, `${site}/theme.js`, file);
    assert.match(html, /<button class="tgl" id="theme" type="button" aria-label="[^"]+">/, file);
  }
  assert.ok(
    !read("landing.js").includes("dataset.theme"),
    "landing.js: the theme lives in theme.js",
  );
});

// theme.js against a minimal page: without ?theme= the page follows the system's scheme, also when
// it changes; the button makes a choice that beats it and travels in the address of the page and of
// every link to another page of the site. Nothing is stored.
function runTheme(href, links, { systemLight = false } = {}) {
  let ready;
  let click;
  let schemeChange;
  const anchors = links.map((link) => ({ href: new URL(link, href).href }));
  const scheme = { matches: systemLight };
  const page = {
    location: new URL(href),
    history: { state: null, replaceState: (_s, _t, url) => (page.location = new URL(url)) },
    root: { dataset: {} },
  };
  const context = {
    URL,
    URLSearchParams,
    get location() {
      return page.location;
    },
    history: page.history,
    matchMedia: (query) => {
      assert.equal(query, "(prefers-color-scheme: light)");
      return Object.assign(scheme, {
        addEventListener: (type, listener) => {
          if (type === "change") schemeChange = listener;
        },
      });
    },
    addEventListener: (type, listener) => {
      if (type === "DOMContentLoaded") ready = listener;
    },
    document: {
      documentElement: page.root,
      querySelectorAll: () => anchors,
      getElementById: (id) =>
        id === "theme"
          ? {
              addEventListener: (_type, listener) => {
                click = listener;
              },
            }
          : null,
    },
  };
  runInNewContext(read("theme.js"), context);
  return {
    page,
    hrefs: () => anchors.map((a) => a.href),
    ready: () => ready(),
    click: () => click(),
    system: (light) => {
      scheme.matches = light;
      schemeChange?.({ matches: light });
    },
  };
}

test("theme.js: ?theme= beats the system at once and travels to the site's other pages", () => {
  const light = runTheme(
    "https://dozo.bot/privacy/?theme=light",
    ["../", "../tr/privacy/", "./", "#main", "https://app.dozo.bot/sign-in?lang=en"],
    { systemLight: false },
  );
  assert.equal(light.page.root.dataset.theme, "light");
  light.ready();
  assert.deepEqual(light.hrefs(), [
    "https://dozo.bot/?theme=light",
    "https://dozo.bot/tr/privacy/?theme=light",
    "https://dozo.bot/privacy/?theme=light",
    "https://dozo.bot/privacy/?theme=light#main",
    "https://app.dozo.bot/sign-in?lang=en",
  ]);
  light.system(false);
  assert.equal(light.page.root.dataset.theme, "light");

  const dark = runTheme("https://dozo.bot/terms/?theme=dark", ["../"], { systemLight: true });
  assert.equal(dark.page.root.dataset.theme, undefined);
  dark.ready();
  assert.deepEqual(dark.hrefs(), ["https://dozo.bot/?theme=dark"]);
  dark.system(true);
  assert.equal(dark.page.root.dataset.theme, undefined);
});

test("theme.js: without ?theme= the page follows the system, also when it changes", () => {
  const { page, hrefs, ready, system } = runTheme("https://dozo.bot/tr/terms/", ["../"], {
    systemLight: true,
  });
  assert.equal(page.root.dataset.theme, "light");
  ready();
  assert.deepEqual(hrefs(), ["https://dozo.bot/tr/"]);
  system(false);
  assert.equal(page.root.dataset.theme, undefined);
  system(true);
  assert.equal(page.root.dataset.theme, "light");
  assert.equal(page.location.href, "https://dozo.bot/tr/terms/");
  assert.deepEqual(hrefs(), ["https://dozo.bot/tr/"]);
  assert.equal(runTheme("https://dozo.bot/", []).page.root.dataset.theme, undefined);
});

test("theme.js: the button's choice beats the system and goes into the address and links", () => {
  const { page, hrefs, ready, click, system } = runTheme(
    "https://dozo.bot/tr/terms/",
    ["../../terms/?lang=en", "../"],
    { systemLight: true },
  );
  ready();
  click();
  assert.equal(page.root.dataset.theme, undefined);
  assert.equal(page.location.href, "https://dozo.bot/tr/terms/?theme=dark");
  assert.deepEqual(hrefs(), [
    "https://dozo.bot/terms/?lang=en&theme=dark",
    "https://dozo.bot/tr/?theme=dark",
  ]);
  system(true);
  assert.equal(page.root.dataset.theme, undefined);
  click();
  assert.equal(page.root.dataset.theme, "light");
  assert.equal(page.location.href, "https://dozo.bot/tr/terms/?theme=light");
  assert.deepEqual(hrefs(), [
    "https://dozo.bot/terms/?lang=en&theme=light",
    "https://dozo.bot/tr/?theme=light",
  ]);
  system(false);
  assert.equal(page.root.dataset.theme, "light");
});
