import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import probes from '../../data/probes.json';
import ref from '../../data/token-reference.json';
import CountUp from './reactbits/CountUp';
import './site.css';

gsap.registerPlugin(ScrollTrigger);

const LABELS: Record<string, string> = {
  english: 'English',
  chinese: 'Chinese',
  code: 'Code',
  numbers: 'Numbers',
  symbols: 'Emoji',
  repeats: 'Repeats',
  multilingual: 'Scripts',
  url: 'URL',
};
const SHORT: Record<string, string> = {
  english: 'En',
  chinese: 'Zh',
  code: 'Cd',
  numbers: 'No',
  symbols: 'Em',
  repeats: 'Rp',
  multilingual: 'Sc',
  url: 'Url',
};
const NAMES: Record<string, string> = {
  o200k_base: 'OpenAI o200k',
  cl100k_base: 'OpenAI cl100k',
  'deepseek-v3': 'DeepSeek-V3',
  qwen3: 'Qwen',
  'glm-4.6': 'GLM-4.6',
  'kimi-k2': 'Kimi K2',
  'minimax-m2': 'MiniMax-M2',
};

const ids = probes.probes.map((p) => p.id);
const rows = ref.tokenizers.map((t) => ({ id: t.id, name: NAMES[t.id] ?? t.id, deltas: t.deltas as Record<string, number> }));
// The example endpoint is sold as Claude and bills exactly like o200k (the relay simulated in the test suite).
const endpoint = rows[0].deltas;
const max = Math.max(...rows.flatMap((r) => ids.map((id) => r.deltas[id])));

function Fingerprint() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ scrollTrigger: { trigger: el, start: 'top 75%', once: true } });
      tl.from('.fp__row--endpoint .fp__bar i', { scaleY: 0, transformOrigin: 'bottom', duration: 0.5, stagger: 0.06, ease: 'power2.out' })
        .from('.fp__row--ref', { opacity: 0.25, duration: 0.4, stagger: 0.05 }, '-=0.2')
        .from('td.is-hit', { backgroundColor: 'rgba(0,0,0,0)', color: '#6b6b6b', duration: 0.3, stagger: 0.02 }, '-=0.1');
    }, el);
    return () => ctx.revert();
  }, []);

  return (
    <div className="fp__wrap" ref={root}>
      <table className="fp__table">
        <caption className="fp__cap">Input tokens billed per probe string: an endpoint sold as Claude against seven known tokenizers</caption>
        <thead>
          <tr>
            <th scope="col">Probe</th>
            {ids.map((id) => (
              <th key={id} scope="col">
                <span className="fp__long">{LABELS[id] ?? id}</span>
                <span className="fp__short">{SHORT[id] ?? id}</span>
              </th>
            ))}
            <th scope="col">Match</th>
          </tr>
        </thead>
        <tbody>
          <tr className="fp__row--endpoint">
            <th scope="row">
              <span className="fp__long">Endpoint sold as Claude</span>
              <span className="fp__short">Endpoint</span>
            </th>
            {ids.map((id) => (
              <td key={id}>
                <span className="fp__bar" aria-hidden="true">
                  <i style={{ height: `${Math.round((endpoint[id] / max) * 100)}%` }} />
                </span>
                {endpoint[id]}
              </td>
            ))}
            <td />
          </tr>
          {rows.map((r) => {
            const hits = ids.filter((id) => r.deltas[id] === endpoint[id]).length;
            const match = hits === ids.length;
            return (
              <tr key={r.id} className={`fp__row--ref${match ? ' is-match' : ''}`}>
                <th scope="row">{r.name}</th>
                {ids.map((id) => (
                  <td key={id} className={r.deltas[id] === endpoint[id] ? 'is-hit' : undefined}>
                    {r.deltas[id]}
                  </td>
                ))}
                <td className="fp__score">{match ? <CountUp to={hits} duration={1.2} delay={0.9} suffix="/8" /> : `${hits}/8`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const el = document.getElementById('fp-root');
if (el) createRoot(el).render(<Fingerprint />);
