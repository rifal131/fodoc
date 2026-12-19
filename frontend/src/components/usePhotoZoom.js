import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 6;
const initial = { scale: 1, x: 0, y: 0 };
const clamp = (value, bound) => Math.max(-bound, Math.min(bound, value));

function gesture(points) {
  const [a, b] = points.values();
  if (!b) return a;
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

export function usePhotoZoom(aspect) {
  const stage = useRef(null);
  const pointers = useRef(new Map());
  const lastTap = useRef(null);
  const [view, setView] = useState(initial);

  // All coordinates are relative to the center of the fitted image. Keep the
  // picture point under the fingers (or cursor) stationary as the scale changes.
  const update = useCallback((factor, from = { x: 0, y: 0 }, to = from) => {
    const node = stage.current;
    if (!node) return;
    const { clientWidth: w, clientHeight: h } = node;
    const width = Math.min(w, h * aspect);
    const height = Math.min(h, w / aspect);
    setView((old) => {
      const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, old.scale * factor));
      const ratio = scale / old.scale;
      const x = clamp(to.x + (old.x - from.x) * ratio, Math.max(0, (width * scale - w) / 2));
      const y = clamp(to.y + (old.y - from.y) * ratio, Math.max(0, (height * scale - h) / 2));
      return { scale, x, y };
    });
  }, [aspect]);

  useLayoutEffect(() => {
    const node = stage.current;
    const resize = new ResizeObserver(() => update(1));
    resize.observe(node);
    const wheel = (event) => {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      update(Math.exp(-delta * 0.002), {
        x: event.clientX - box.left - box.width / 2,
        y: event.clientY - box.top - box.height / 2,
      });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      resize.disconnect();
    };
  }, [update]);

  useEffect(() => {
    const keydown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") update(1.25);
      else if (event.key === "-") update(0.8);
      else if (event.key === "0") setView(initial);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [update]);

  const point = (e) => {
    const rect = stage.current.getBoundingClientRect();
    return { x: e.clientX - rect.left - rect.width / 2, y: e.clientY - rect.top - rect.height / 2 };
  };

  const onPointerDown = (e) => {
    if (e.button !== 0 || pointers.current.size >= 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    pointers.current.set(e.pointerId, { ...p, start: p, time: performance.now() });
    if (pointers.current.size > 1) {
      pointers.current.forEach((v) => { v.moved = true; });
      lastTap.current = null;
    }
  };

  const onPointerMove = (e) => {
    const points = pointers.current;
    const pointer = points.get(e.pointerId);
    if (!pointer) return;
    const old = gesture(points);
    const p = point(e);
    const moved = pointer.moved || Math.hypot(p.x - pointer.start.x, p.y - pointer.start.y) > 5;
    points.set(e.pointerId, { ...pointer, ...p, moved });
    const next = gesture(points);
    if (points.size === 2) update(next.distance / old.distance, old, next);
    else if (moved && view.scale > 1) update(1, old, next);
  };

  const onPointerUp = (e) => {
    const pointer = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    if (!pointer || pointer.moved || performance.now() - pointer.time > 300) return;
    const last = lastTap.current;
    if (last && pointer.time - last.time < 330 && Math.hypot(pointer.x - last.x, pointer.y - last.y) < 32) {
      if (view.scale === 1) update(2.5, pointer);
      else setView(initial);
      lastTap.current = null;
    } else lastTap.current = pointer;
  };

  return {
    handlers: {
      ref: stage, onPointerDown, onPointerMove, onPointerUp,
      onLostPointerCapture: (e) => pointers.current.delete(e.pointerId),
      onPointerCancel: (e) => pointers.current.delete(e.pointerId),
    },
    scale: view.scale,
    transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
    zoom: update,
    reset: () => setView(initial),
  };
}
