/* The drawing. Links are plain SVG, steps are real buttons, so the keyboard and screen readers work. */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { stepWords as runStepWords, type StepStatus } from '@/features/runs/api';
import { cx } from '@/lib/cx';
import { Icon } from '@/ui/Icon';
import { Badge, Button } from '@/ui/kit';
import {
  after, H, kinds, numbers, portNames, portsOf, portY, W, type Graph, type Issue, type Link, type Port, type Step,
} from './graph'; // prettier-ignore
import s from './workflows.module.scss';

const GRID = 10;
const snap = (n: number) => Math.max(0, Math.round(n / GRID) * GRID);
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5];

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const bend = Math.max(40, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - 16 - bend},${y2} ${x2 - 16},${y2}`;
};

export function Canvas({
  graph,
  chosen,
  issues,
  words,
  results,
  onChoose,
  onMove,
  onLink,
  onRemove,
}: {
  graph: Graph;
  chosen: string;
  issues: Issue[];
  words: (x: Step) => string;
  results: Map<string, StepStatus> | null;
  onChoose: (id: string) => void;
  onMove: (id: string, x: number, y: number, key?: string) => void;
  onLink: (l: Link) => void;
  onRemove: (id: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [wire, setWire] = useState<{ id: string; port: Port; x: number; y: number } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, w: 800, h: 460 });
  const box = useRef<HTMLDivElement>(null);
  const start = useRef({ x: 0, y: 0, left: 0, top: 0, moved: false });

  useEffect(() => {
    const el = box.current!;
    const look = () => setView({ x: el.scrollLeft, y: el.scrollTop, w: el.clientWidth, h: el.clientHeight });
    const watch = new ResizeObserver(look);
    watch.observe(el);
    // A wheel with Ctrl zooms this drawing and not the whole page.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) - Math.sign(e.deltaY)))]!);
    };
    el.addEventListener('scroll', look, { passive: true });
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      watch.disconnect();
      el.removeEventListener('scroll', look);
      el.removeEventListener('wheel', wheel);
    };
  }, []);

  const place = (x: Step) => (drag?.id === x.id ? { x: drag.x, y: drag.y } : { x: x.x, y: x.y });
  const at = new Map(graph.steps.map((x) => [x.id, { ...place(x), type: x.type }]));
  const wide = Math.max(view.w / zoom, ...graph.steps.map((x) => x.x + W + 80));
  const high = Math.max(view.h / zoom, ...graph.steps.map((x) => x.y + H + 80));
  const number = numbers(graph);
  const bad = new Set(issues.map((i) => i.step));
  const inOrder = [...graph.steps].sort((a, b) => number.get(a.id)! - number.get(b.id)!);

  const point = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return {
      x: (e.clientX - r.left + box.current!.scrollLeft) / zoom,
      y: (e.clientY - r.top + box.current!.scrollTop) / zoom,
    };
  };
  const keys = (e: KeyboardEvent, x: Step) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (way) {
      e.preventDefault();
      const by = e.shiftKey ? 50 : GRID;
      onMove(x.id, snap(x.x + way[0]! * by), snap(x.y + way[1]! * by), `move ${x.id}`);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && x.type !== 'trigger') {
      e.preventDefault();
      onRemove(x.id);
    }
  };
  const say = (x: Step) => {
    const ways = portsOf(x.type).flatMap((p) =>
      after(graph, x.id, p).map((t) => `${portNames[p].toLowerCase()} step ${number.get(t)}`),
    );
    const n = issues.filter((i) => i.step === x.id).length;
    const result = results?.get(x.id);
    return [
      `Step ${number.get(x.id)}, ${kinds[x.type].name}: ${words(x)}`,
      ways.length > 0 && ways.join(', '),
      n > 0 && `${n} ${n === 1 ? 'problem' : 'problems'}`,
      result && `Simulation: ${runStepWords[result][1]}`,
    ]
      .filter(Boolean)
      .join('. ');
  };
  return (
    <div className={s.canvas}>
      <div
        ref={box}
        className={s.view}
        onPointerDown={(e) => {
          // Pulling the empty background moves the view.
          if (e.button !== 0 || (e.target as HTMLElement).closest('[data-step]')) return;
          const el = box.current!;
          start.current = {
            x: e.clientX,
            y: e.clientY,
            left: el.scrollLeft,
            top: el.scrollTop,
            moved: false,
          };
          el.setPointerCapture?.(e.pointerId);
          el.dataset['pull'] = 'true';
        }}
        onPointerMove={(e) => {
          const el = box.current!;
          if (el.dataset['pull'] !== 'true') return;
          el.scrollLeft = start.current.left - (e.clientX - start.current.x);
          el.scrollTop = start.current.top - (e.clientY - start.current.y);
        }}
        onPointerUp={() => delete box.current!.dataset['pull']}
        onPointerCancel={() => delete box.current!.dataset['pull']}
      >
        <div style={{ width: wide * zoom, height: high * zoom }}>
          <div className={s.world} style={{ width: wide, height: high, transform: `scale(${zoom})` }}>
            <svg width={wide} height={high} aria-hidden="true">
              <defs>
                {(['next', 'yes', 'no'] as const).map((p) => (
                  <marker
                    key={p}
                    id={`tip-${p}`}
                    data-port={p}
                    viewBox="0 0 8 8"
                    refX="0"
                    refY="4"
                    markerUnits="userSpaceOnUse"
                    markerWidth="10"
                    markerHeight="10"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8 z" />
                  </marker>
                ))}
              </defs>
              {graph.links.map((l) => {
                const [a, b] = [at.get(l.source), at.get(l.target)];
                if (!a || !b) return null;
                const [x1, y1, x2, y2] = [a.x + W, a.y + portY(a.type, l.port), b.x, b.y + H / 2];
                const lit = chosen === l.source || chosen === l.target;
                return (
                  <g
                    key={`${l.source}-${l.port}-${l.target}`}
                    className={s.link}
                    data-port={l.port}
                    data-lit={lit}
                  >
                    <path
                      d={curve(x1, y1, x2, y2)}
                      markerEnd={`url(#tip-${l.port === 'each' ? 'next' : l.port})`}
                    />
                    {l.port !== 'next' && (
                      <g transform={`translate(${x1 + 24},${y1 + (y2 - y1) * 0.12})`}>
                        <rect x={-15} y={-9} width={30} height={18} rx={9} />
                        <text textAnchor="middle" y={4}>
                          {portNames[l.port]}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
              {wire && (
                <path
                  className={s.wire}
                  d={curve(
                    at.get(wire.id)!.x + W,
                    at.get(wire.id)!.y + portY(at.get(wire.id)!.type, wire.port),
                    wire.x,
                    wire.y,
                  )}
                />
              )}
            </svg>
            {inOrder.map((x) => {
              const { x: left, y: top } = place(x);
              const kind = kinds[x.type];
              const result = results?.get(x.id);
              return (
                <div key={x.id} data-step={x.id} className={s.step} style={{ left, top }}>
                  <button
                    type="button"
                    id={`step-${x.id}`}
                    className={cx(s.card, bad.has(x.id) && s.bad)}
                    data-tone={kind.tone}
                    aria-pressed={chosen === x.id}
                    aria-label={say(x)}
                    onClick={() => !start.current.moved && onChoose(x.id)}
                    onKeyDown={(e) => keys(e, x)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      start.current = { x: e.clientX, y: e.clientY, left: x.x, top: x.y, moved: false };
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                      e.currentTarget.dataset['held'] = 'true';
                    }}
                    onPointerMove={(e) => {
                      if (e.currentTarget.dataset['held'] !== 'true') return;
                      const [dx, dy] = [e.clientX - start.current.x, e.clientY - start.current.y];
                      if (!start.current.moved && Math.hypot(dx, dy) < 4) return;
                      start.current.moved = true;
                      setDrag({
                        id: x.id,
                        x: snap(start.current.left + dx / zoom),
                        y: snap(start.current.top + dy / zoom),
                      });
                    }}
                    onPointerUp={(e) => {
                      delete e.currentTarget.dataset['held'];
                      if (drag) onMove(x.id, drag.x, drag.y);
                      setDrag(null);
                    }}
                    onPointerCancel={(e) => {
                      delete e.currentTarget.dataset['held'];
                      setDrag(null);
                    }}
                  >
                    <span className={s.head}>
                      <Icon name={kind.icon} size={14} /> {kind.name}
                      {bad.has(x.id) && <Icon name="circle-alert" size={14} />}
                      {result && (
                        <Badge tone={runStepWords[result][0]}>
                          {result === 'done' ? 'OK' : runStepWords[result][1]}
                        </Badge>
                      )}
                    </span>{' '}
                    <span className={s.words}>{words(x)}</span>
                  </button>
                  {x.type !== 'trigger' && <i className={s.dot} style={{ left: -6, top: H / 2 - 6 }} />}
                  {portsOf(x.type).map((p) => (
                    // Pulling a line is the mouse way. The keyboard way is “Connect to…” in the panel.
                    <i
                      key={p}
                      className={cx(s.dot, s.out)}
                      data-port={p}
                      title={`Pull a line: ${portNames[p]}`}
                      style={{ left: W - 6, top: portY(x.type, p) - 6 }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                        setWire({ id: x.id, port: p, ...point(e) });
                      }}
                      onPointerMove={(e) => wire && setWire({ ...wire, ...point(e) })}
                      onPointerCancel={() => setWire(null)}
                      onPointerUp={(e) => {
                        if (!wire) return;
                        const to = point(e);
                        setWire(null);
                        const hit = graph.steps.find(
                          (t) => to.x > t.x - 16 && to.x < t.x + W && to.y > t.y - 8 && to.y < t.y + H + 8,
                        );
                        if (hit && hit.id !== x.id) onLink({ source: x.id, target: hit.id, port: p });
                      }}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className={s.zoom} role="group" aria-label="Zoom">
        <Button
          size="sm"
          aria-label="Zoom out"
          icon="minus"
          disabled={zoom === ZOOMS[0]}
          onClick={() => setZoom(ZOOMS[ZOOMS.indexOf(zoom) - 1]!)}
        />
        <Button size="sm" aria-label={`Zoom is ${zoom * 100}%. Back to 100%`} onClick={() => setZoom(1)}>
          {zoom * 100}%
        </Button>
        <Button
          size="sm"
          aria-label="Zoom in"
          icon="plus"
          disabled={zoom === ZOOMS.at(-1)}
          onClick={() => setZoom(ZOOMS[ZOOMS.indexOf(zoom) + 1]!)}
        />
      </div>
      <svg
        className={s.map}
        viewBox={`0 0 ${wide} ${high}`}
        aria-hidden="true"
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const k = Math.max(wide / r.width, high / r.height);
          const [x, y] = [
            (e.clientX - r.left - r.width / 2) * k + wide / 2,
            (e.clientY - r.top - r.height / 2) * k + high / 2,
          ];
          box.current!.scrollTo({ left: x * zoom - view.w / 2, top: y * zoom - view.h / 2 });
        }}
      >
        {graph.steps.map((x) => (
          <rect key={x.id} {...place(x)} width={W} height={H} rx={12} data-bad={bad.has(x.id)} />
        ))}
        <rect
          className={s.seen}
          x={view.x / zoom}
          y={view.y / zoom}
          width={view.w / zoom}
          height={view.h / zoom}
        />
      </svg>
    </div>
  );
}
