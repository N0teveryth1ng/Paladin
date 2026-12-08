import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Canvas } from '../render/Canvas';
import { layoutArchitecture } from '../layout/layout';
import small from '../fixtures/small_architecture.json';

describe('export capture content', () => {
  it('capture root contains one icon element per node and no <img> with a remote URL', async () => {
    const layout = await layoutArchitecture(small as any);
    const { container } = render(
      <div style={{ width: 1200, height: 800 }}>
        <Canvas
          result={layout}
          issues={[]}
          theme="light"
          locked={false}
          focus={null}
          zoom={null}
          fitNonce={0}
          overviewNonce={0}
          fixtureName="small"
          selection={null}
          onSelect={() => {}}
          onClearSelection={() => {}}
          onReady={() => {}}
        />
      </div>
    );
    const nodes = container.querySelectorAll('[data-testid="component-node"]');
    expect(nodes.length).toBe(layout.nodes.filter(n=>n.kind==='component').length);
    nodes.forEach((node) => {
      // lucide renders inline svg icons
      expect(node.querySelectorAll('svg').length).toBeGreaterThanOrEqual(1);
    });
    const remoteImgs = Array.from(container.querySelectorAll('img')).filter((img) => /^(https?:)?\/\//.test(img.getAttribute('src') || ''));
    expect(remoteImgs).toEqual([]);
  });
});
