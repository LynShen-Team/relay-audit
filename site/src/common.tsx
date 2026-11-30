import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useLayoutEffect, useRef, useState } from 'react';
import { COMMAND } from './data';
import { Dict } from './i18n';

gsap.registerPlugin(ScrollTrigger);

export const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Run a GSAP timeline scoped to a section, starting when it scrolls into view. */
export function useScene(build: (tl: gsap.core.Timeline) => void, opts: { repeat?: boolean } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reduced()) return;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({
        repeat: opts.repeat ? -1 : 0,
        repeatDelay: 2.2,
        paused: true,
        scrollTrigger: { trigger: el, start: 'top 70%', onEnter: () => tl.play(), onEnterBack: () => tl.play(), onLeave: () => tl.pause(), onLeaveBack: () => tl.pause() },
      });
      build(tl);
    }, el);
    return () => ctx.revert();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}

export function Copy({ t }: { t: Dict }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="cmd__copy"
      onClick={() => {
        navigator.clipboard?.writeText(COMMAND).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        });
      }}
    >
      {done ? t.copied : t.copy}
    </button>
  );
}

