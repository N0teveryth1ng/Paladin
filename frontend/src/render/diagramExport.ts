import { getNodesBounds } from "@xyflow/react";
import { toPng } from "html-to-image";
import type { LayoutResult } from "../layout/layoutTypes";

function mermaidId(value: string): string {
  return `n_${value.replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

export function toMermaid(layout: LayoutResult): string {
  const lines = ["flowchart LR"];
  for (const node of layout.nodes) {
    if (node.kind === "component" && node.component) {
      lines.push(`  ${mermaidId(node.id)}["${node.component.name.replace(/["\n\r]/g, " ")}"]`);
    }
  }
  for (const edge of layout.edges) {
    const from = layout.nodes.find((node) => node.id === edge.from);
    const to = layout.nodes.find((node) => node.id === edge.to);
    if (from?.kind !== "component" || to?.kind !== "component") continue;
    const arrow = edge.type === "async" ? "-.->" : "-->";
    const label = edge.label.replace(/["|\n\r]/g, " ").trim();
    lines.push(`  ${mermaidId(edge.from)} ${arrow}${label ? `|${label}|` : ""} ${mermaidId(edge.to)}`);
  }
  return `${lines.join("\n")}\n`;
}

function fileName(title: string): string {
  return title.trim().replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "paladin-diagram";
}

function downloadBlob(blob: Blob, name: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function showNotice(message: string): void {
  const el = document.createElement("div");
  el.textContent = message;
  el.style.position = "fixed";
  el.style.right = "16px";
  el.style.bottom = "16px";
  el.style.zIndex = "9999";
  el.style.padding = "8px 12px";
  el.style.borderRadius = "8px";
  el.style.font = "12px/1.4 ui-sans-serif, system-ui, sans-serif";
  el.style.background = "#111827";
  el.style.color = "#fff";
  el.style.boxShadow = "0 4px 12px rgba(0,0,0,.2)";
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 2400);
}

type CaptureResult = { blob: Blob; scaled: boolean; width: number; height: number; pixelRatio: number; transform: string; bounds: { x: number; y: number; width: number; height: number } };

export type CapturePlan = {
  bounds: { x: number; y: number; width: number; height: number };
  cssWidth: number;
  cssHeight: number;
  pixelRatio: number;
  outputWidth: number;
  outputHeight: number;
  transform: string;
  scaled: boolean;
};

export function computeCapturePlan(layout: LayoutResult): CapturePlan | null {
  const nodes = layout.nodes.map((n) => ({
    id: n.id,
    position: { x: n.absoluteX, y: n.absoluteY },
    width: n.width,
    height: n.height,
  }));
  if (nodes.length === 0) return null;
  const bounds = getNodesBounds(nodes as any);
  const padding = 32;
  // Output size comes ONLY from graph bounds + 32px padding on each side.
  const cssWidth = Math.max(1, Math.ceil(bounds.width + padding * 2));
  const cssHeight = Math.max(1, Math.ceil(bounds.height + padding * 2));

  // Legibility: default pixelRatio 2. Narrow graph content (<800px) is upscaled by pixelRatio, never by adding space.
  let pixelRatio = 2;
  if (bounds.width < 800) {
    pixelRatio = Math.max(2, Math.ceil(2000 / Math.max(1, cssWidth)));
  }
  // Cap longest side at 8192px when possible, but never go below pixelRatio 2.
  const maxSide = Math.max(cssWidth, cssHeight);
  let scaled = false;
  if (maxSide * pixelRatio > 8192) {
    const capped = 8192 / maxSide;
    pixelRatio = capped >= 2 ? capped : 2;
    scaled = true;
  }

  const outputWidth = Math.round(cssWidth * pixelRatio);
  const outputHeight = Math.round(cssHeight * pixelRatio);
  // Place graph at scale 1 with 32px padding; no container/window/viewport sizing.
  const tx = -bounds.x + padding;
  const ty = -bounds.y + padding;
  const transform = `translate(${tx}px, ${ty}px) scale(1)`;
  return { bounds, cssWidth, cssHeight, pixelRatio, outputWidth, outputHeight, transform, scaled };
}

async function captureCanvasPng(layout: LayoutResult, theme: "light" | "dark"): Promise<CaptureResult | null> {
  const viewportEl = document.querySelector(".react-flow__viewport") as HTMLElement | null;
  const flowEl = document.querySelector(".react-flow") as HTMLElement | null;
  if (!viewportEl || !flowEl) return null;

  const plan = computeCapturePlan(layout);
  if (!plan) return null;

  await (document as any).fonts?.ready;

  const bg = theme === "dark" ? "#1E1E1E" : "#f5f5f5";
  // Ensure theme vars are available inside the captured subtree (html-to-image clones into foreignObject).
  const root = document.documentElement;
  const prevTheme = viewportEl.getAttribute("data-theme");
  viewportEl.setAttribute("data-theme", theme);
  const computed = getComputedStyle(root);
  const prevVars: Record<string, string> = {};
  const copyVar = (name: string) => {
    const v = computed.getPropertyValue(name).trim();
    if (v && !(name in prevVars)) { prevVars[name] = viewportEl.style.getPropertyValue(name); viewportEl.style.setProperty(name, v); }
  };
  for (const name of ["--background","--foreground","--card","--border","--muted","--muted-foreground","--accent","--danger","--success","--warning","--surface","--surface-2","--line","--text","--text-muted","--primary"]) copyVar(name);
  for (let i = 0; i < computed.length; i++) {
    const name = computed[i];
    if (name.startsWith("--paladin") || name.startsWith("--color-") || name.startsWith("--radius")) copyVar(name);
  }

  let dataUrl: string;
  try {
    dataUrl = await toPng(viewportEl, {
      backgroundColor: bg,
      width: plan.cssWidth,
      height: plan.cssHeight,
      pixelRatio: plan.pixelRatio,
      style: {
        width: `${plan.cssWidth}px`,
        height: `${plan.cssHeight}px`,
        transform: plan.transform,
        transformOrigin: "0 0",
      },
      filter: (node) => {
        if (!(node instanceof HTMLElement)) return true;
        const cls = node.className?.toString?.() ?? "";
        if (cls.includes("react-flow__controls")) return false;
        if (cls.includes("react-flow__minimap")) return false;
        if (cls.includes("react-flow__panel")) return false;
        if (cls.includes("react-flow__attribution")) return false;
        if (cls.includes("react-flow__handle")) return false;
        if (cls.includes("react-flow__resize-control")) return false;
        if (cls.includes("react-flow__edgeupdater")) return false;
        if (node.getAttribute?.("data-testid") === "selection-toolbar") return false;
        return true;
      },
    });
  } finally {
    if (prevTheme === null) viewportEl.removeAttribute("data-theme"); else viewportEl.setAttribute("data-theme", prevTheme);
    for (const [name, v] of Object.entries(prevVars)) {
      if (v) viewportEl.style.setProperty(name, v); else viewportEl.style.removeProperty(name);
    }
  }

  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return { blob, scaled: plan.scaled, width: plan.outputWidth, height: plan.outputHeight, pixelRatio: plan.pixelRatio, transform: plan.transform, bounds: plan.bounds };
}

export async function downloadPng(layout: LayoutResult, theme: "light" | "dark"): Promise<void> {
  try {
    const result = await captureCanvasPng(layout, theme);
    if (!result) { showNotice("Could not capture canvas image."); return; }
    if (result.scaled) showNotice("Image scaled to fit");
    downloadBlob(result.blob, `${fileName(layout.title)}.png`);
  } catch (err) {
    console.error("[export] downloadPng failed", err);
    showNotice("Image export failed.");
  }
}

export async function copyPngToClipboard(layout: LayoutResult, theme: "light" | "dark"): Promise<boolean> {
  try {
    const result = await captureCanvasPng(layout, theme);
    if (!result) { showNotice("Could not capture canvas image."); return false; }
    if (result.scaled) showNotice("Image scaled to fit");
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": result.blob })]);
      showNotice("Image copied.");
      return true;
    } catch {
      downloadBlob(result.blob, `${fileName(layout.title)}.png`);
      showNotice("Clipboard unavailable. Downloaded PNG instead.");
      return false;
    }
  } catch (err) {
    console.error("[export] copyPng failed", err);
    showNotice("Image export failed.");
    return false;
  }
}

export async function downloadSvg(_layout: LayoutResult, _theme: "light" | "dark"): Promise<void> {
  return downloadPng(_layout, _theme);
}

export async function downloadWorkspaceBundle(
  layout: LayoutResult,
  theme: "light" | "dark",
  draft: unknown,
  positions: Record<string, { x: number; y: number }>,
  name: string,
): Promise<void> {
  const base = fileName(name);
  const payload: WorkspaceFile = { version: 1, saved_at: new Date().toISOString(), name, draft, positions };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }), `${base}.paladin.json`);
  const result = await captureCanvasPng(layout, theme).catch(() => null);
  if (result?.blob) downloadBlob(result.blob, `${base}.png`);
}

export interface WorkspaceFile {
  version: number;
  saved_at?: string;
  name?: string;
  draft: unknown;
  positions?: Record<string, { x: number; y: number }>;
}

export function downloadWorkspaceFile(
  draft: unknown,
  positions: Record<string, { x: number; y: number }>,
  name: string,
): void {
  const payload: WorkspaceFile = {
    version: 1,
    saved_at: new Date().toISOString(),
    name,
    draft,
    positions,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  downloadBlob(blob, `${fileName(name)}.paladin.json`);
}

export async function openWorkspaceFile(): Promise<WorkspaceFile | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.paladin.json,application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<WorkspaceFile>;
        if (!parsed || typeof parsed !== "object" || !("draft" in parsed)) {
          resolve(null);
          return;
        }
        resolve({
          version: typeof parsed.version === "number" ? parsed.version : 1,
          saved_at: typeof parsed.saved_at === "string" ? parsed.saved_at : undefined,
          name: typeof parsed.name === "string" ? parsed.name : file.name.replace(/\.paladin\.json$|\.json$/i, ""),
          draft: parsed.draft,
          positions: parsed.positions && typeof parsed.positions === "object" ? parsed.positions as Record<string, { x: number; y: number }> : {},
        });
      } catch {
        resolve(null);
      }
    };
    input.click();
  });
}
