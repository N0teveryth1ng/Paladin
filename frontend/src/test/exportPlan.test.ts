import { describe, expect, it } from 'vitest';
import { computeCapturePlan } from '../render/diagramExport';
import { layoutArchitecture } from '../layout/layout';
import small from '../fixtures/small_architecture.json';
import full from '../fixtures/full_coverage_architecture.json';
import large from '../fixtures/large_architecture.json';

describe('export capture plan', () => {
  it.each([
    ['small', small],
    ['full', full],
    ['large', large],
  ])('%s: size equals (bounds+padding)*pixelRatio within 2px and graph fills >=85%', async (_name, draft) => {
    const layout = await layoutArchitecture(draft as any);
    const plan = computeCapturePlan(layout)!;
    expect(plan).not.toBeNull();
    const padding = 32;
    const expectedCssW = plan.bounds.width + padding * 2;
    const expectedCssH = plan.bounds.height + padding * 2;
    expect(Math.abs(plan.cssWidth - expectedCssW)).toBeLessThanOrEqual(2);
    expect(Math.abs(plan.cssHeight - expectedCssH)).toBeLessThanOrEqual(2);
    expect(Math.abs(plan.outputWidth - plan.cssWidth * plan.pixelRatio)).toBeLessThanOrEqual(2);
    expect(Math.abs(plan.outputHeight - plan.cssHeight * plan.pixelRatio)).toBeLessThanOrEqual(2);

    const widthOccupancy = plan.bounds.width / plan.cssWidth;
    const heightOccupancy = plan.bounds.height / plan.cssHeight;
    expect(widthOccupancy).toBeGreaterThanOrEqual(0.85);
    expect(heightOccupancy).toBeGreaterThanOrEqual(0.85);
  });
});
