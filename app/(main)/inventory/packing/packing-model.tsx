"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Camera, Geometry, Mesh, Program, Renderer, Transform } from "ogl";
import { Button } from "@/components/ui/button";
import type { Layout, PackingBox, PlanItem, Vector } from "@/lib/packing-plans/contracts";

const palette: Vector[] = [[0.14, 0.49, 0.64], [0.91, 0.48, 0.13], [0.27, 0.60, 0.41],
  [0.52, 0.40, 0.69], [0.81, 0.35, 0.53], [0.21, 0.37, 0.75]];
const initial = { yaw: 0.65, pitch: 0.48, zoom: 1, selected: -1 };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const cubeEdges = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
const unitTint = (color: Vector, unit: number) => {
  const shade = [1, 0.78, 1.21, 0.88][(unit - 1) % 4];
  return color.map((value) => shade > 1 ? value + (1 - value) * (shade - 1) : value * shade);
};

export function PackingModel({ box, items, layout }: { box: PackingBox; items: PlanItem[]; layout: Layout }) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(initial);
  const [error, setError] = useState("");
  const latest = useRef(view);
  const redraw = useRef<() => void>(() => {});
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const colors = new Map(items.map((item, index) => [item.lineId, palette[index % palette.length]]));
  const names = new Map(items.map((item) => [item.lineId, item]));

  useEffect(() => {
    latest.current = view;
    redraw.current();
  }, [view]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", "Interactive 3D packing layout");
    canvas.className = "block h-full w-full";
    if (!canvas.getContext("webgl", { alpha: false, antialias: true })) {
      setError("3D rendering is unavailable. The placement table below shows the full layout.");
      return;
    }
    setError("");
    const renderer = new Renderer({ canvas, webgl: 1, alpha: false, dpr: Math.min(2, window.devicePixelRatio || 1) });
    const { gl } = renderer;
    gl.clearColor(0.94, 0.96, 0.98, 1);
    const camera = new Camera(gl, { fov: 40 });
    const scene = new Transform();
    const geometry = new Box(gl);
    const scale = Math.max(...box.size);
    // Packing uses X/Y along the box base and Z upwards. OGL uses Y upwards.
    const point = (at: Vector): Vector => [
      (at[0] - box.size[0] / 2) / scale,
      (at[2] - box.size[2] / 2) / scale,
      (at[1] - box.size[1] / 2) / scale,
    ];
    const shader = {
      vertex: `
        attribute vec3 position;
        attribute vec3 normal;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        uniform mat3 normalMatrix;
        varying vec3 direction;
        void main() {
          direction = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragment: `
        precision mediump float;
        uniform vec3 tint;
        varying vec3 direction;
        void main() {
          float light = 0.64 + 0.36 * max(dot(normalize(direction), normalize(vec3(0.5, 0.8, 1.0))), 0.0);
          gl_FragColor = vec4(tint * light, 1.0);
        }`,
    };
    const assignedColors = new Map(items.map((item, index) => [item.lineId, palette[index % palette.length]]));
    const solids = layout.placements.map((piece) => {
      const tint = unitTint(assignedColors.get(piece.lineId) ?? palette[0], piece.unit);
      const program = new Program(gl, { ...shader, uniforms: { tint: { value: tint } } });
      const mesh = new Mesh(gl, { geometry, program });
      mesh.position.set(...point([piece.at[0] + piece.size[0] / 2, piece.at[1] + piece.size[1] / 2, piece.at[2] + piece.size[2] / 2]));
      mesh.scale.set(piece.size[0] / scale, piece.size[2] / scale, piece.size[1] / scale);
      mesh.setParent(scene);
      return { program, tint };
    });
    const edges = (at: Vector, size: Vector) => cubeEdges.flatMap((edge) => edge.flatMap((corner) =>
      point([at[0] + (corner & 1 ? size[0] : 0), at[1] + (corner & 2 ? size[1] : 0), at[2] + (corner & 4 ? size[2] : 0)])));
    const vertices = [...edges([0, 0, 0], box.size),
      ...layout.placements.flatMap((piece) => edges(piece.at, piece.size))];
    const wire = new Geometry(gl, { position: { size: 3, data: new Float32Array(vertices) } });
    const wireProgram = new Program(gl, {
      vertex: `
        attribute vec3 position;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragment: "precision mediump float; void main() { gl_FragColor = vec4(0.22, 0.27, 0.36, 1.0); }",
    });
    const edgesMesh = new Mesh(gl, { geometry: wire, program: wireProgram, mode: gl.LINES });
    edgesMesh.renderOrder = 1;
    edgesMesh.setParent(scene);
    element.appendChild(canvas);
    function draw() {
      const { yaw, pitch, zoom, selected } = latest.current;
      const radius = 2.6 / zoom;
      camera.position.set(radius * Math.sin(yaw) * Math.cos(pitch), radius * Math.sin(pitch), radius * Math.cos(yaw) * Math.cos(pitch));
      camera.lookAt([0, 0, 0]);
      solids.forEach(({ program, tint }, index) => {
        program.uniforms.tint.value = selected === index ? [1, 0.72, 0.13]
          : selected < 0 ? tint : tint.map((value) => value * 0.55 + 0.25);
      });
      renderer.render({ scene, camera });
    }
    function size() {
      const width = Math.max(1, element!.clientWidth);
      const height = Math.max(1, element!.clientHeight);
      renderer.setSize(width, height);
      camera.perspective({ aspect: width / height });
      draw();
    }
    redraw.current = draw;
    const observer = new ResizeObserver(size);
    observer.observe(element);
    size();
    return () => {
      redraw.current = () => {};
      observer.disconnect();
      solids.forEach(({ program }) => program.remove());
      wireProgram.remove();
      wire.remove();
      geometry.remove();
      canvas.remove();
    };
  }, [box, items, layout]);

  return <section className="grid gap-3" aria-label="Packing arrangement">
    <div ref={host} className="h-72 overflow-hidden rounded-md border bg-slate-100 touch-none"
      hidden={Boolean(error)} onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY };
      }} onPointerMove={(event) => {
        if (!drag.current) return;
        const { x, y } = drag.current;
        drag.current = { x: event.clientX, y: event.clientY };
        const dx = event.clientX - x;
        const dy = event.clientY - y;
        setView((current) => ({ ...current, yaw: current.yaw - dx * 0.012, pitch: clamp(current.pitch + dy * 0.012, -1.3, 1.3) }));
      }} onLostPointerCapture={() => { drag.current = undefined; }} />
    {error && <p role="status" className="text-sm">{error}</p>}
    {!error && <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={() => setView((current) => ({ ...current, yaw: current.yaw - Math.PI / 8 }))}>Rotate left</Button>
      <Button variant="outline" size="sm" onClick={() => setView((current) => ({ ...current, yaw: current.yaw + Math.PI / 8 }))}>Rotate right</Button>
      <label className="flex items-center gap-2 text-sm">Zoom<input type="range" min={0.55} max={1.8} step={0.05} value={view.zoom}
        onChange={(event) => setView((current) => ({ ...current, zoom: Number(event.target.value) }))} /></label>
      <Button variant="outline" size="sm" onClick={() => setView(initial)}>Reset view</Button>
    </div>}
    <div className="max-h-52 overflow-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Placement coordinates in millimeters</caption>
        <thead><tr><th className="p-2">Unit</th><th>X, Y, Z (mm)</th><th>Oriented size (mm)</th></tr></thead>
        <tbody>{layout.placements.map((row, index) => {
          const item = names.get(row.lineId);
          const color = unitTint(colors.get(row.lineId) ?? palette[0], row.unit);
          return <tr key={row.lineId + ":" + row.unit} className={view.selected === index ? "bg-muted" : ""}>
            <td className="p-2"><button type="button" className="inline-flex items-center gap-2 text-left underline underline-offset-2"
              aria-pressed={view.selected === index} onClick={() => setView((current) => ({ ...current, selected: current.selected === index ? -1 : index }))}>
              <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ background: "rgb(" + color.map((value) => Math.round(value * 255)).join(",") + ")" }} />
              {item?.name} · {item?.sku} #{row.unit}</button></td>
            <td className="whitespace-nowrap">{row.at.join(", ")}</td><td className="whitespace-nowrap">{row.size.join(" × ")}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}
