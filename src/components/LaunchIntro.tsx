import { useEffect, useRef, type CSSProperties } from 'react';

const INTRO_MS = 5200;

const FRAGMENTS = Array.from({ length: 18 }, (_, i) => {
  const angle = (i / 18) * Math.PI * 2 + (i % 3) * 0.18;
  const distance = 90 + ((i * 37) % 130);
  return {
    dx: Math.round(Math.cos(angle) * distance),
    dy: Math.round(Math.sin(angle) * distance * 0.72),
    rot: -180 + ((i * 61) % 360),
    size: 7 + (i % 4) * 3,
  };
});

const SPARKS = Array.from({ length: 14 }, (_, i) => ({
  left: 12 + ((i * 19) % 76),
  top: 16 + ((i * 23) % 64),
  delay: (i % 7) * 0.27,
  size: 3 + (i % 3) * 2,
}));

interface Props {
  onDone: () => void;
}

export default function LaunchIntro({ onDone }: Props) {
  const doneRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const finish = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      onDone();
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    timerRef.current = window.setTimeout(finish, reduced ? 900 : INTRO_MS - 120);

    // Warm the images while the first beat is still dark.
    ['/intro/bg.webp', '/intro/hoshino-run.png', '/intro/hoshino-jump.png', '/intro/hoshino-cheer.png'].forEach((src) => {
      const img = new Image();
      img.src = src;
    });

    return () => {
      window.removeEventListener('keydown', onKey);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      document.body.style.overflow = bodyOverflow;
    };
  }, [onDone]);

  return (
    <div className="intro" role="dialog" aria-modal="true" aria-label="星野登场动画">
      <div className="intro-bg" />
      <div className="intro-sky-glow" />
      <div className="intro-vignette" />

      <div className="intro-sparks" aria-hidden="true">
        {SPARKS.map((spark, i) => (
          <i
            key={i}
            style={{
              left: `${spark.left}%`,
              top: `${spark.top}%`,
              width: spark.size,
              height: spark.size,
              animationDelay: `${spark.delay}s`,
            }}
          />
        ))}
      </div>

      <div className="intro-stage">
        <div className="intro-block" aria-hidden="true">
          <div className="intro-cube">
            <span className="cube-face cube-top" />
            <span className="cube-face cube-left" />
            <span className="cube-face cube-right" />
            <i className="ore o1" />
            <i className="ore o2" />
            <i className="ore o3" />
            <i className="ore o4" />
            <i className="ore o5" />
            <i className="ore o6" />
            <i className="ore o7" />
            <i className="ore o8" />
          </div>
          <div className="intro-crack" />
          <div className="intro-frags">
            {FRAGMENTS.map((fragment, i) => (
              <i
                key={i}
                style={
                  {
                    width: fragment.size,
                    height: fragment.size,
                    '--dx': `${fragment.dx}px`,
                    '--dy': `${fragment.dy}px`,
                    '--rot': `${fragment.rot}deg`,
                    marginLeft: -fragment.size / 2,
                    marginTop: -fragment.size / 2,
                  } as CSSProperties
                }
              />
            ))}
          </div>
        </div>

        <div className="intro-hero">
          <div className="intro-hero-shadow" />
          <div className="intro-pose intro-run">
            <img src="/intro/hoshino-run.png" alt="" draggable={false} />
          </div>
          <div className="intro-pose intro-jump">
            <img src="/intro/hoshino-jump.png" alt="" draggable={false} />
          </div>
          <div className="intro-pose intro-cheer">
            <img src="/intro/hoshino-cheer.png" alt="" draggable={false} />
          </div>
          <div className="intro-dust" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        </div>

        <div className="intro-flash" aria-hidden="true" />
      </div>

      <div className="intro-brand">
        <span className="intro-brand-mark">Z</span>
        <span>
          HOSHINO LAUNCHER
          <small>MINECRAFT · 星野启动</small>
        </span>
      </div>

      <div className="intro-copy">
        <div className="intro-kicker">MOONLIGHT IN THE BLOCKS</div>
        <h1>
          星野，<em>出发！</em>
        </h1>
        <p>扛起镐子，把月光挖进方块里。</p>
        <div className="intro-rule">
          <i />
          <span>正在唤醒世界</span>
        </div>
      </div>

      <button className="intro-skip" type="button" onClick={onDone}>
        跳过 <kbd>Esc</kbd>
      </button>
      <div className="intro-progress" aria-hidden="true">
        <i />
      </div>
    </div>
  );
}
