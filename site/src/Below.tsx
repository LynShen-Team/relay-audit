import { gsap } from 'gsap';
import { useEffect, useRef, useState } from 'react';
import { Copy, reduced, useScene } from './common';
import { ENDPOINT, MAX_DELTA, PROBE_IDS, PROBE_LABELS, REPO, TOKENIZERS } from './data';
import { Dict, Lang } from './i18n';
import SpotlightCard from './reactbits/SpotlightCard';
import TextType from './reactbits/TextType';

/** A number that counts up once it scrolls into view. */
function Count({ from, to }: { from: number; to: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced()) {
      el.textContent = String(to);
      return;
    }
    const v = { n: from };
    const tween = gsap.to(v, {
      n: to,
      duration: 2.2,
      delay: 0.3,
      ease: 'power2.out',
      paused: true,
      onUpdate: () => {
        el.textContent = String(Math.round(v.n));
      },
    });
    const io = new IntersectionObserver(([e]) => e.isIntersecting && tween.play(), { threshold: 0.5 });
    io.observe(el);
    return () => {
      io.disconnect();
      tween.kill();
    };
  }, [from, to]);
  return <span ref={ref}>{from}</span>;
}

export function Fingerprint({ t }: { t: Dict }) {
  // Cycle through the candidates and land on the one that matches; a click pins any of them.
  const order = ['deepseek-v4', 'qwen3.8', 'glm-5.3', 'kimi-k3', 'minimax-m3', 'o200k_base'];
  const [pick, setPick] = useState('deepseek-v4');
  const [pinned, setPinned] = useState(false);
  const [live, setLive] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setLive(e.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!live || pinned) return;
    if (reduced()) {
      setPick('o200k_base');
      return;
    }
    let i = 0;
    setPick(order[0]);
    const id = setInterval(() => {
      i = (i + 1) % (order.length + 2);
      setPick(order[Math.min(i, order.length - 1)]);
    }, 1300);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, pinned]);
  const cand = TOKENIZERS.find((x) => x.id === pick)!;
  const hits = PROBE_IDS.filter((id) => cand.deltas[id] === ENDPOINT[id]).length;
  const full = hits === PROBE_IDS.length;
  return (
    <section className="sec" id="how">
      <div className="wrap">
        <p className="kicker">{t.fp.kicker}</p>
        <h2>{t.fp.title}</h2>
        <p className="body">{t.fp.body}</p>
        <div className={`fp${full ? ' fp--hit' : ''}`} ref={box}>
          <div className="fp__legend">
            <span className="fp__key fp__key--ep">{t.fp.endpoint}</span>
            <span className="fp__vs">{t.fp.against}</span>
            <div className="fp__picks" role="group">
              {TOKENIZERS.filter((x) => !['cl100k_base', 'qwen3', 'glm-4.6'].includes(x.id)).map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className={x.id === pick ? 'is-on' : ''}
                  onClick={() => {
                    setPinned(true);
                    setPick(x.id);
                  }}
                >
                  {x.name}
                </button>
              ))}
            </div>
          </div>
          <div className="fp__chart">
            {PROBE_IDS.map((id) => {
              const same = cand.deltas[id] === ENDPOINT[id];
              return (
                <div key={id} className={`fp__col${same ? ' is-same' : ' is-diff'}`}>
                  <div className="fp__bars">
                    <span className="fp__b fp__b--ep" style={{ height: `${(ENDPOINT[id] / MAX_DELTA) * 100}%` }}>
                      <em>{ENDPOINT[id]}</em>
                    </span>
                    <span className="fp__b fp__b--cand" style={{ height: `${(cand.deltas[id] / MAX_DELTA) * 100}%` }}>
                      <em>{cand.deltas[id]}</em>
                    </span>
                  </div>
                  <span className="fp__label">{PROBE_LABELS[id]}</span>
                </div>
              );
            })}
          </div>
          <div className="fp__result">
            <span className="fp__big">
              {hits}
              <small>/8 {t.fp.exact}</small>
            </span>
            {full ? (
              <span className="fp__found">
                {t.fp.found} <b>{cand.name}</b>
              </span>
            ) : (
              <span className="fp__found fp__found--dim">{cand.name}</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function Signature({ t }: { t: Dict }) {
  const sig = 'EqQBCkYIBRgCIkBxR8mZt2wQ9vLk3aN4pHs7uYcE0fJ6gDqWb5Tn1oVr8MiKzXy';
  const from = 22;
  const ref = useScene(
    (tl) => {
      tl.from('.sig__block', { opacity: 0, y: 16, duration: 0.4 })
        .to('.sig__c.is-t', { color: '#ff5a4e', backgroundColor: 'rgba(255,90,78,.16)', duration: 0.05, stagger: 0.09 })
        .to('.sig__c.is-t', { rotateX: 360, duration: 0.5, stagger: 0.05 }, '<')
        .from('.sig__wire', { scaleX: 0, transformOrigin: 'left', duration: 0.5, stagger: 0.15 })
        .from('.sig__lane', { opacity: 0, x: 20, duration: 0.35, stagger: 0.2 }, '<0.2')
        .from('.sig__res', { opacity: 0, scale: 0.85, duration: 0.35, stagger: 0.25, ease: 'back.out(2)' });
    },
    { repeat: true },
  );
  return (
    <section className="sec">
      <div className="wrap">
        <p className="kicker">{t.sig.kicker}</p>
        <h2>{t.sig.title}</h2>
        <p className="body">{t.sig.body}</p>
        <div className="sig" ref={ref}>
          <div className="sig__block">
            <span className="sig__tag">{t.sig.block}</span>
            <code className="sig__sig">
              signature:{' '}
              {[...sig].map((c, i) => (
                <span key={i} className={`sig__c${i >= from && i < from + 8 ? ' is-t' : ''}`}>
                  {c}
                </span>
              ))}
              …
            </code>
          </div>
          <div className="sig__fork">
            <span className="sig__wire" />
            <span className="sig__wire" />
          </div>
          <div className="sig__lanes">
            <div className="sig__lane sig__lane--good">
              <span className="sig__who">{t.sig.genuine}</span>
              <span className="sig__res">
                <b>{t.sig.rejected}</b>
                <em>✓ {t.sig.gTag}</em>
              </span>
            </div>
            <div className="sig__lane sig__lane--bad">
              <span className="sig__who">{t.sig.fake}</span>
              <span className="sig__res">
                <b>{t.sig.accepted}</b>
                <em>✗ {t.sig.fTag}</em>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Bill({ t, lang }: { t: Dict; lang: Lang }) {
  const ref = useScene((tl) => {
    tl.from('.bill__yours', { scaleX: 0, transformOrigin: 'left', duration: 0.4 })
      .from('.bill__hidden', { scaleX: 0, transformOrigin: 'left', duration: 1.4, ease: 'power2.inOut' })
      .from('.bill__legend > *', { opacity: 0, y: 6, duration: 0.3, stagger: 0.15 });
  });
  return (
    <section className="sec">
      <div className="wrap" ref={ref}>
        <p className="kicker">{t.bill.kicker}</p>
        <h2 className="bill__title">
          {t.bill.title}{' '}
          <span className="bill__num">
            <Count from={15} to={294} />
          </span>{' '}
          {t.bill.unit}
        </h2>
        <div className="bill__bar" aria-hidden="true">
          <span className="bill__yours" style={{ width: `${(15 / 294) * 100}%` }} />
          <span className="bill__hidden" style={{ width: `${(279 / 294) * 100}%` }} />
        </div>
        <div className="bill__legend">
          <span>
            <i className="sw sw--yours" />
            15 · {t.bill.yours}
          </span>
          <span>
            <i className="sw sw--hidden" />
            +279 · {t.bill.hidden}
          </span>
        </div>
        <div className="bill__quote">
          <p>{t.bill.quoteLabel}</p>
          <TextType key={lang} as="blockquote" text={[t.bill.quote]} typingSpeed={38} loop={false} startOnVisible showCursor cursorCharacter="▍" />
        </div>
        <p className="note">{t.bill.note}</p>
      </div>
    </section>
  );
}

export function Stream({ t }: { t: Dict }) {
  const n = 28;
  const ref = useScene(
    (tl) => {
      tl.set('.dots i', { opacity: 0, scale: 0 })
        .to('.dots--real i', { opacity: 1, scale: 1, duration: 0.12, stagger: 0.11, ease: 'back.out(3)' }, 0.35)
        .to('.dots--fake i', { opacity: 1, scale: 1, duration: 0.12, stagger: 0.004, ease: 'back.out(3)' }, 3.2)
        .to('.stream__clock', { width: '100%', duration: 3.6, ease: 'none' }, 0);
    },
    { repeat: true },
  );
  return (
    <section className="sec">
      <div className="wrap" ref={ref}>
        <p className="kicker">{t.stream.kicker}</p>
        <h2>{t.stream.title}</h2>
        <p className="body">{t.stream.body}</p>
        <div className="stream">
          <div className="stream__row">
            <span className="stream__name">{t.stream.real}</span>
            <div className="dots dots--real">
              {Array.from({ length: n }, (_, i) => (
                <i key={i} />
              ))}
            </div>
            <span className="stream__t">0.4s {t.stream.ttft}</span>
          </div>
          <div className="stream__row">
            <span className="stream__name">{t.stream.fake}</span>
            <div className="dots dots--fake">
              {Array.from({ length: n }, (_, i) => (
                <i key={i} />
              ))}
            </div>
            <span className="stream__t stream__t--bad">3.2s {t.stream.ttft}</span>
          </div>
          <div className="stream__axis">
            <span className="stream__clock" />
          </div>
        </div>
      </div>
    </section>
  );
}

export function Checks({ t }: { t: Dict }) {
  return (
    <section className="sec" id="checks">
      <div className="wrap">
        <p className="kicker">{t.checks.kicker}</p>
        <h2>{t.checks.title}</h2>
        <div className="grid">
          {t.checks.items.map(([name, text, level]) => (
            <SpotlightCard key={name} className="cell" spotlightColor={level === 'strong' ? 'rgba(62,207,142,0.22)' : 'rgba(255,255,255,0.14)'} theme="dark">
              <span className={`lvl lvl--${level}`}>{level}</span>
              <h3>{name}</h3>
              <p>{text}</p>
            </SpotlightCard>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Run({ t, lang }: { t: Dict; lang: Lang }) {
  return (
    <section className="sec sec--run" id="run">
      <div className="wrap">
        <p className="kicker">{t.run.kicker}</p>
        <h2>{t.run.title}</h2>
        <p className="body">{t.run.body}</p>
        <div className="term">
          <div className="term__head">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
          </div>
          <pre>
            <span className="cmd__sig">$</span> export RELAY_AUDIT_KEY=sk-...{'\n'}
            <span className="cmd__sig">$</span>{' '}
            <TextType key={lang} text={['npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-opus-5-5']} typingSpeed={28} loop={false} startOnVisible showCursor cursorCharacter="▍" />
          </pre>
          <Copy t={t} />
        </div>
        <a className="btn btn--big" href={REPO}>
          {t.source} →
        </a>
      </div>
    </section>
  );
}


export default function Below({ t, lang }: { t: Dict; lang: Lang }) {
  return (
    <>
      <Fingerprint t={t} />
      <Signature t={t} />
      <Bill t={t} lang={lang} />
      <Stream t={t} />
      <Checks t={t} />
      <Run t={t} lang={lang} />
    </>
  );
}
