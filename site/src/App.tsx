import { lazy, Suspense, useEffect, useState } from 'react';
import { Copy, useScene } from './common';
import { ENDPOINT, MAX_DELTA, PROBE_IDS, PROBE_LABELS, REPO } from './data';
import { Dict, initialLang, Lang, T } from './i18n';
import Shuffle from './reactbits/Shuffle';

// Below the first screen, and the WebGL background, load after the page is up.
const Below = lazy(() => import('./Below'));
const GridScan = lazy(() => import('./reactbits/GridScan'));

function ScanCard({ t }: { t: Dict }) {
  const ref = useScene(
    (tl) => {
      tl.from('.scan__bar i', { scaleY: 0, transformOrigin: 'bottom', duration: 0.45, stagger: 0.12, ease: 'power3.out' })
        .from('.scan__num', { opacity: 0, duration: 0.2, stagger: 0.12 }, '<0.1')
        .from('.scan__cmp', { opacity: 0, y: 8, duration: 0.3 })
        .from('.scan__cand', { opacity: 0, x: -12, duration: 0.25, stagger: 0.1 })
        .to('.scan__cand--hit', { backgroundColor: 'rgba(255,90,78,.14)', borderColor: 'rgba(255,90,78,.6)', duration: 0.3 })
        .from('.scan__stamp', { scale: 1.8, opacity: 0, rotate: -8, duration: 0.45, ease: 'back.out(2)' });
    },
    { repeat: true },
  );
  const cands = [
    { name: 'OpenAI o200k', hits: 8 },
    { name: 'GLM-5.3', hits: 4 },
    { name: 'DeepSeek-V4', hits: 2 },
  ];
  return (
    <div className="scan" ref={ref} aria-hidden="true">
      <div className="scan__head">
        <span className="dot" />
        <span className="dot" />
        <span className="dot" />
        <span className="scan__host">api.example.com</span>
        <span className="scan__claims">
          {t.scan.claims} <b>claude-opus-5-5</b>
        </span>
      </div>
      <p className="scan__label">{t.scan.probing}</p>
      <div className="scan__bars">
        {PROBE_IDS.map((id) => (
          <div key={id} className="scan__col">
            <span className="scan__num">{ENDPOINT[id]}</span>
            <span className="scan__bar">
              <i style={{ height: `${(ENDPOINT[id] / MAX_DELTA) * 100}%` }} />
            </span>
            <span className="scan__probe">{PROBE_LABELS[id]}</span>
          </div>
        ))}
      </div>
      <p className="scan__label scan__cmp">{t.scan.comparing}</p>
      <div className="scan__cands">
        {cands.map((c) => (
          <div key={c.name} className={`scan__cand${c.hits === 8 ? ' scan__cand--hit' : ''}`}>
            <span>{c.name}</span>
            <span className="scan__score">{c.hits}/8</span>
          </div>
        ))}
      </div>
      <div className="scan__stamp">
        <b>{t.scan.verdict}</b>
        <span>{t.scan.match}</span>
      </div>
    </div>
  );
}

function Hero({ t, lang }: { t: Dict; lang: Lang }) {
  return (
    <section className="hero" id="top">
      <div className="hero__bg" aria-hidden="true">
        <Suspense fallback={null}>
          <GridScan linesColor="#24272d" scanColor="#3ecf8e" cells={9} glow={0.45} trail={0.6} scanDuration={3} scanDelay={1.2} />
        </Suspense>
      </div>
      <div className="wrap hero__grid">
        <div className="hero__text">
          <p className="eyebrow">{t.eyebrow}</p>
          <Shuffle key={lang} tag="h1" className="h1" text={t.h1} shuffleDirection="right" duration={0.4} animationMode="evenodd" shuffleTimes={2} stagger={0.03} triggerOnce respectReducedMotion textAlign="left" />
          <p className="lead">{t.lead}</p>
          <div className="cmd">
            <code>
              <span className="cmd__sig">$</span> npx github:LynShen-Team/relay-audit --model claude-opus-5-5 …
            </code>
            <Copy t={t} />
          </div>
          <div className="hero__actions">
            <a className="btn" href={REPO}>
              {t.source} →
            </a>
            <span className="facts">{t.facts.join(' · ')}</span>
          </div>
        </div>
        <ScanCard t={t} />
      </div>
    </section>
  );
}

export default function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const t = T[lang];
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    try {
      localStorage.setItem('lang', lang);
    } catch {
      /* ignore */
    }
  }, [lang]);
  return (
    <>
      <header className="nav">
        <div className="wrap nav__bar">
          <a className="logo" href="#top">
            <span className="logo__mark" aria-hidden="true" />
            relay-audit
          </a>
          <nav className="nav__links">
            <a href="#how">{t.nav.how}</a>
            <a href="#checks">{t.nav.checks}</a>
            <a href="#run">{t.nav.run}</a>
            <a href={REPO}>{t.nav.github}</a>
          </nav>
          <button type="button" className="lang" onClick={() => setLang(lang === 'en' ? 'zh' : 'en')}>
            {lang === 'en' ? '中文' : 'EN'}
          </button>
        </div>
      </header>
      <main>
        <Hero t={t} lang={lang} />
        <Suspense fallback={<div style={{ minHeight: '100vh' }} />}>
          <Below t={t} lang={lang} />
        </Suspense>
      </main>
      <footer className="foot">
        <div className="wrap foot__bar">
          <span>{t.foot.made}</span>
          <span className="foot__dim">{t.foot.credits}</span>
        </div>
      </footer>
    </>
  );
}
