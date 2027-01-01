/** The page markup. `t` is one language from copy.mjs. */
const lines = (parts) => parts.map((part) => `<span class="ln">${part}</span>`).join(' ');
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function page({ t, code, root, links, origin, lines: loc, rule, gate, gateHash }) {
  const url = code === 'zh' ? origin : `${origin}en/`;
  const otherHref = code === 'zh' ? 'en/' : '../';
  const movie = `${root}assets/video/porthole-v3.1-${code}.mp4`;
  // Both links also play the right file when scripts are disabled.
  const watch = (cls, detail = '') => `<a class="${cls} watch" href="${movie}" aria-haspopup="dialog" aria-controls="player">
    <svg width="14" height="16" viewBox="0 0 14 16" fill="none" aria-hidden="true"><path d="M1.5 1.5 12.5 8l-11 6.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
    ${detail ? `<span class="watch__detail">${detail}</span>` : ''}<span class="watch__label">${t.demo.watch}</span>
    <span class="mono">00:30</span>
  </a>`;
  // Chinese has no spaces to break at, so let lines break between clauses first.
  const clauses = (body) => (code === 'zh' ? body.replace(/[^，。]+[，。]/g, '<span class="clause">$&</span>') : body);
  const scenes = ['hero', 'turn', 'app', 'rules', 'kernel', 'limits', 'download'];
  const strings = {
    reused: t.turn.reused, fresh: t.turn.fresh, request: t.turn.request, contextOf: t.turn.contextOf,
    thinking: t.hero.thinking, vessel: t.turn.who.vessel, model: t.turn.who.model, you: t.turn.who.you, read: t.turn.read,
    askRead: t.turn.askRead, running: t.turn.running, exit: t.turn.exit, editedExit: t.turn.editedExit,
    skipped: t.turn.skipped, skipReason: t.turn.skipReason, proposed: t.turn.proposed, actual: t.turn.actual,
    replyRun: t.turn.replyRun, replySkip: t.turn.replySkip, files: t.drawer.files, unknown: t.drawer.unknown,
  };
  const structured = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'StarVessel',
    alternateName: '星舟',
    description: t.description,
    url,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'macOS 14+ (arm64), Windows 11 (x64)',
    softwareVersion: '2.0.0',
    downloadUrl: links.release,
    license: 'https://opensource.org/licenses/MIT',
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    author: { '@type': 'Person', name: 'Shin', url: 'https://github.com/shin4' },
  };

  return `<!doctype html>
<html lang="${t.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <!-- Nothing on this page may load from another origin. The browser enforces it. -->
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' '${gateHash}'; style-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
  <title>${t.title}</title>
  <meta name="description" content="${t.description}">
  <meta name="theme-color" content="#0B0C0E">
  <link rel="canonical" href="${url}">
  <link rel="alternate" hreflang="zh-CN" href="${origin}">
  <link rel="alternate" hreflang="en" href="${origin}en/">
  <link rel="alternate" hreflang="x-default" href="${origin}en/">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="StarVessel">
  <meta property="og:locale" content="${t.ogLocale}">
  <meta property="og:title" content="${t.title}">
  <meta property="og:description" content="${t.description}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${origin}assets/img/share-${code}.jpg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" type="image/svg+xml" href="${root}assets/img/logo-dark.svg">
  <link rel="preload" href="${root}assets/fonts/geist.woff2" as="font" type="font/woff2" crossorigin>
${code === 'zh' ? `  <link rel="preload" href="${root}assets/fonts/han.woff2" as="font" type="font/woff2" crossorigin>\n` : ''}  <link rel="stylesheet" href="${root}site.css">
  <script>${gate}</script>
  <script type="module" src="${root}site.js"></script>
  <script type="application/ld+json">${JSON.stringify(structured)}</script>
</head>
<body data-root="${root}" data-lang="${code}">
<a class="skip" href="#turn">${t.skip}</a>

<!-- The one line that runs through the page, and the black and paper on either side of it. -->
<canvas id="line" aria-hidden="true"></canvas>

<header class="top">
  <a class="top__brand" href="#hero"><img src="${root}assets/img/logo-dark.svg" width="28" height="28" alt="">${t.brand ? `<span class="top__han">${t.brand}</span>` : ''}<span>StarVessel</span></a>
  <nav class="top__links">
    <a href="${links.repo}">${t.github}</a>
    <a href="${otherHref}" lang="${t.other.lang}" hreflang="${t.other.lang}">${t.other.label}</a>
  </nav>
  <button class="pill needs-js" id="pill" type="button" aria-haspopup="dialog" aria-controls="drawer">
    <i class="dot" id="pillDot" hidden></i>${t.porthole}
    <span class="pill__tape" aria-hidden="true"><i class="pill__read"></i><i class="pill__now"></i></span>
    <kbd data-key>⌘.</kbd>
  </button>
</header>

<main>
<section class="hero" id="hero">
  <div class="hero__text invert">
    <p class="hero__thinking"><i class="ring"></i>${t.hero.thinking}</p>
    <h1 class="display">${lines(t.hero.lines)}</h1>
    <div class="hero__foot">
      <p class="hero__lead"><strong>${t.hero.lead}</strong><br>${t.hero.sub}</p>
      <p class="hero__cta"><a class="btn btn--solid" href="#download">${t.hero.download}</a>${watch('btn')}</p>
    </div>
  </div>
  <input class="range needs-live" id="heroRange" type="range" min="0" max="100" value="64" aria-label="${t.hero.move}">
</section>

<section class="turn" id="turn">
  <div class="turn__ask invert">
    <span class="turn__no" aria-hidden="true">03</span>
    <h2 class="display">${t.turn.question}</h2>
  </div>
  <div class="turn__stage" id="stage">
    <ol class="trace" id="trace">
      <li class="req req--1" id="req1">
        <button class="req__name" type="button" data-req="1">${t.turn.request} 1 <b>22.6k</b></button>
        <div class="track"><div class="tape"><i></i></div><span class="delta">+1.7k</span></div>
        <dl>
          <div class="row" id="row1a"><dt>${t.turn.who.model}</dt><dd>${t.turn.askRead}</dd></div>
          <div class="row" id="row1b"><dt>${t.turn.who.vessel}</dt><dd>${t.turn.read} <code>tests/auth_test.rs</code><span class="ms">14ms</span><i class="mark" id="mark1"></i></dd></div>
        </dl>
      </li>
      <li class="req req--2" id="req2">
        <button class="req__name" type="button" data-req="2">${t.turn.request} 2 <b>24.6k</b></button>
        <div class="track"><div class="tape"><i></i></div><span class="delta">+2.0k</span></div>
        <dl>
          <div class="row" id="row2a"><dt>${t.turn.who.model}</dt><dd>${t.turn.propose}</dd></div>
          <div class="row" id="outcome" tabindex="-1" hidden><dt></dt><dd></dd></div>
        </dl>
        <div class="confirm" id="confirm" role="group" aria-label="${t.turn.confirmAria}">
          <div class="confirm__ask" id="ask">
            <span class="confirm__state"><i class="dot"></i>${t.turn.waiting}</span>
            <code class="confirm__cmd"><span>exec</span> cargo test --lib auth</code>
            <span class="confirm__acts needs-js">
              <button class="btn btn--quiet" type="button" data-act="skip">${t.turn.skip}</button>
              <button class="btn btn--quiet" type="button" data-act="edit">${t.turn.edit}</button>
              <button class="btn btn--solid" type="button" data-act="run">${t.turn.run} <span aria-hidden="true">↵</span></button>
            </span>
          </div>
          <form class="confirm__ask" id="editForm" hidden>
            <input id="editInput" type="text" value="cargo test --lib auth" aria-label="${t.turn.editLabel}" autocomplete="off" autocapitalize="off" spellcheck="false" required>
            <span class="confirm__acts">
              <button class="btn btn--quiet" type="button" data-act="cancel">${t.turn.cancelEdit}</button>
              <button class="btn btn--solid" type="submit">${t.turn.recheck}</button>
            </span>
          </form>
          <p class="note">${t.turn.note}${code === 'en' ? ' ' : ''}${t.turn.demo}</p>
        </div>
      </li>
      <li class="req req--3" id="req3" hidden>
        <button class="req__name" type="button" data-req="3">${t.turn.request} 3 <b></b></button>
        <div class="track"><div class="tape"><i></i></div><span class="delta"></span></div>
        <dl>
          <div class="row" id="row3a"><dt>${t.turn.who.model}</dt><dd><span id="reply" aria-live="polite"></span><button class="again" type="button" id="again">${t.turn.again}</button></dd></div>
        </dl>
      </li>
      <li class="returns" aria-hidden="true"><svg><path id="return1" pathLength="1"/><path id="arrow1"/><path id="return2" pathLength="1"/><path id="arrow2"/></svg></li>
    </ol>
    <section class="ctx" id="ctx">
      <h3><span id="ctxName">${t.turn.request} 2</span> ${t.turn.contextOf} <b id="ctxIn">24.6k</b> <span class="ctx__max">/ 128k</span></h3>
      <p class="ctx__legend"><span><i class="key key--hatch"></i>${t.turn.reused} <b id="ctxReused">19.2k</b></span><span><i class="key"></i>${t.turn.fresh} <b id="ctxFresh">5.4k</b></span></p>
      <dl class="ctx__parts">
${t.turn.buckets.map((name, i) => `        <div><dt>${name}</dt><dd><span class="ctx__delta" data-delta="${i}">${['', '', '+1.9k', '+100'][i]}</span><b data-bucket="${i}">${['800', '700', '5.4k', '17.7k'][i]}</b></dd></div>`).join('\n')}
      </dl>
    </section>
  </div>
</section>

<div class="fly" id="fly1" aria-hidden="true"><div class="tape"><i></i></div></div>
<div class="fly" id="fly2" aria-hidden="true"><div class="tape"><i></i></div></div>

<section class="app" id="app">
  <div class="app__stage">
    <div class="app__copy">
      <h2 class="display">${lines(t.app.title)}</h2>
      <p>${t.app.sub}</p>
      ${watch('app__watch', t.demo.more)}
    </div>
    <picture>
      <source media="(max-width: 760px)" srcset="${root}assets/img/drawer-${code}.webp" width="758" height="1480">
      <img id="shot" src="${root}assets/img/app-${code}.webp" srcset="${root}assets/img/app-${code}-1280.webp 1280w, ${root}assets/img/app-${code}.webp 2240w" sizes="min(67vw, 151svh)" width="2240" height="1480" loading="lazy" decoding="async" alt="${t.app.alt}">
    </picture>
  </div>
</section>

<section class="rules" id="rules">
  <div class="rules__stage">
    <div class="rules__copy">
      <h2 class="display">${lines(t.rules.title)}</h2>
      <p>${clauses(t.rules.sub)}</p>
    </div>
    <div class="loop" id="loop">
      <ol class="loop__moments needs-live" aria-label="${t.rules.aria}">
${t.rules.moments.map((m, i) => `        <li><button type="button" data-moment="${i}">${m.when}</button></li>`).join('\n')}
      </ol>
      <span class="loop__who loop__who--model needs-live" aria-hidden="true">${t.rules.model}</span>
      <span class="loop__who loop__who--vessel needs-live" aria-hidden="true">${t.rules.vessel}</span>
      <div class="loop__body">
${t.rules.moments.map((m, i) => `        <article data-rule="${i}"><h3><small>${m.when}</small>${m.rule}</h3><p class="mono">${m.how}</p>${m.what ? `<p>${m.what}</p>` : ''}</article>`).join('\n')}
      </div>
    </div>
    <figure class="toml" id="toml">
      <figcaption>~/.starvessel/rules/cargo-check.toml</figcaption>
      <pre><code>${escape(rule)}</code></pre>
    </figure>
  </div>
</section>

<section class="kernel" id="kernel">
  <div class="kernel__stage">
    <div class="kernel__copy">
      <h2 class="display">${lines(t.kernel.title)}</h2>
      <p>${t.kernel.sub(`<b>${loc}</b>`)}</p>
    </div>
    <div class="kernel__fig" id="fig">
      <canvas id="ticks" role="img" aria-label="${t.kernel.alt(loc)}"></canvas>
      <noscript><img src="${root}kernel.svg" alt="${t.kernel.alt(loc)}"></noscript>
      <input class="range needs-js" id="lineRange" type="range" min="1" max="2020" value="1" aria-label="${t.kernel.range}">
    </div>
    <p class="kernel__read"><a id="codeLink" href="${links.core}"><span id="codeAt">crates/sv-core/src</span><code id="codeText" class="needs-js">${t.kernel.hint}</code></a></p>
  </div>
</section>

<section class="limits" id="limits">
  <div class="limits__body invert">
    <h2 class="display">${lines(t.limits.title)}</h2>
    <dl id="list">
${t.limits.rows.map(([name, body]) => `      <div><dt>${name}</dt><dd>${clauses(body)}</dd></div>`).join('\n')}
    </dl>
  </div>
</section>

<section class="download" id="download">
  <div class="download__text invert">
    <h2 class="display"><i class="slot" id="slot" aria-hidden="true"></i>${t.download.title}</h2>
    <div class="download__list">
      <div class="os" data-os="mac">
        <h3>${t.download.mac.os} <span>${t.download.mac.chip}</span></h3>
        <a class="btn btn--solid" href="${links.mac}">${t.download.mac.cta} <span class="mono">${t.download.mac.size}</span></a>
        <p>${t.download.mac.note}</p>
      </div>
      <div class="os" data-os="win">
        <h3>${t.download.win.os} <span>${t.download.win.chip}</span></h3>
        <a class="btn btn--solid" href="${links.win}">${t.download.win.cta} <span class="mono">${t.download.win.size}</span></a>
        <p>${t.download.win.note}<br><a href="${links.winOffline}">${t.download.win.offline}</a></p>
      </div>
    </div>
    <footer>
      <div class="download__links">
        <a href="${links.release}">${t.download.version}</a>
        <a href="${links.sums}">${t.download.sums}</a>
        <a href="${links.repo}">${t.download.source}</a>
        <a href="${links.license}">${t.download.license}</a>
      </div>
      <a class="download__featured" href="${links.productHunt}" lang="en">
        ${t.download.featured}
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 10 10 2M2 2h8v8" stroke="currentColor" stroke-width="1.3"/></svg>
      </a>
    </footer>
  </div>
</section>
</main>

<dialog class="player" id="player" aria-labelledby="playerTitle">
  <div class="player__head">
    <h2 id="playerTitle">${t.demo.title}</h2>
    <button type="button" aria-label="${t.demo.close}" autofocus>×</button>
  </div>
  <div class="player__frame">
    <template><video controls playsinline preload="none" aria-label="${t.demo.title}"></video></template>
    <button type="button" hidden aria-label="${t.demo.watch}"><img data-src="${root}assets/img/porthole-demo-${code}.webp" alt=""></button>
    <a hidden href="${movie}">${t.demo.fallback}</a>
  </div>
</dialog>

<dialog class="drawer" id="drawer" aria-label="${t.drawer.aria}">
  <div class="drawer__head"><h2>${t.drawer.toc}</h2><button type="button" id="drawerClose" aria-label="${t.drawer.close}">×</button></div>
  <ol class="drawer__toc">
${scenes.map((id) => `    <li><a href="#${id}"><i class="mark"></i>${t[id].name}</a></li>`).join('\n')}
  </ol>
  <p class="drawer__legend"><span><i class="key key--hatch"></i>${t.drawer.legend.read}</span><span><i class="key"></i>${t.drawer.legend.now}</span><span><i class="key key--blank"></i>${t.drawer.legend.left}</span></p>
  <div class="drawer__ledger">
    <h3>${t.drawer.ledger} <b id="ledgerSum"></b></h3>
    <ul id="ledger"></ul>
    <p class="drawer__third">${t.drawer.third} <b id="ledgerThird">0</b></p>
    <p>${t.drawer.note}</p>
    <p><a href="${links.site}">${t.drawer.source}</a> <a href="${links.repo}">${t.github}</a></p>
  </div>
</dialog>

<script type="application/json" id="strings">${JSON.stringify(strings).replace(/</g, '\\u003c')}</script>
</body>
</html>
`;
}
