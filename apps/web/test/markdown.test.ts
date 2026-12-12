import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/skills/markdown';

describe('renderMarkdown (skill preview)', () => {
  it('renders headings, lists, code and emphasis', () => {
    const html = renderMarkdown('# Title\n\n- one\n- **two**\n\n1. first\n\nUse `cic_diff` and *care*.\n\n```\nnpm test\n```');
    expect(html).toBe(
      '<h1>Title</h1>\n<ul>\n<li>one</li>\n<li><strong>two</strong></li>\n</ul>\n<ol>\n<li>first</li>\n</ol>\n<p>Use <code>cic_diff</code> and <em>care</em>.</p>\n<pre><code>npm test</code></pre>',
    );
  });

  it('never lets HTML through', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>\n# <script>alert(1)</script>\n- `<b>`\n```\n</code><script>x</script>\n```');
    expect(html).not.toMatch(/<(img|script|b)\b/i);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;/code&gt;&lt;script&gt;');
  });
});
