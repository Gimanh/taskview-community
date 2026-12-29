import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { CommentMarkdownWriter } from '../CommentMarkdownWriter';

type Provider = 'github' | 'gitlab' | 'gitea';
type WriteCase = { html: string; provider?: Provider; mentionLogins?: Map<number, string> };

const U2 = 702;
const U3 = 703;
const MISSING = 799;
const LOGINS = new Map<number, string>([[U2, 'bobby'], [U3, 'carol@corp.test']]);

const write = (args: WriteCase) =>
    CommentMarkdownWriter.write({ html: args.html, provider: args.provider ?? 'github', mentionLogins: args.mentionLogins ?? LOGINS });

const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
const render = (markdown: string) => md.render(markdown);
const mention = (id: number, label: string) => `<span data-type="mention" data-id="${id}" data-label="${label}" class="mention">@${label}</span>`;
const linesOutsideFences = (markdown: string) => {
    const lines: string[] = [];
    let fence: string | null = null;
    for (const line of markdown.split('\n')) {
        const open = line.match(/^\s*(`{3,}|~{3,})/);
        if (open && (fence === null || line.trim().startsWith(fence))) {
            fence = fence === null ? open[1] : null;
            continue;
        }
        if (fence === null) lines.push(line);
    }
    return lines;
};

describe('CommentMarkdownWriter', () => {
    it('T-20 writes inline formatting; underline keeps only the text', () => {
        expect(write({ html: '<p>a <strong>b</strong> <em>c</em> <s>d</s> <u>e</u></p>' }).trim()).toBe('a **b** _c_ ~~d~~ e');
        expect(write({ html: '<p>a <b>b</b> <i>c</i> <s>d</s> <u>e</u></p>' }).trim()).toBe('a **b** _c_ ~~d~~ e');
    });

    it('T-21 sizes code fences to their content and never escapes code', () => {
        const inline = write({ html: '<p><code>x`y</code></p>' }).trim();
        expect(inline).toBe('`` x`y ``');
        expect(render(inline)).toContain('<code>x`y</code>');

        const block = write({ html: '<pre><code>l1\n```\nl2 *raw* _x_</code></pre>' });
        expect(block).toContain('````');
        expect(render(block)).toContain('<pre><code>l1\n```\nl2 *raw* _x_\n</code></pre>');
    });

    it('T-22 writes quotes, nested lists and line breaks that render back to the same structure', () => {
        const html = '<blockquote><p>quoted</p></blockquote><ul><li><p>one</p><ol><li><p>inner</p></li></ol></li><li><p>two</p></li></ul><p>a<br>b</p>';
        const markdown = write({ html });
        expect(markdown).toMatch(/^> quoted$/m);
        expect(markdown).toMatch(/^- one$/m);
        expect(markdown).toMatch(/^\s+1\. inner$/m);
        const back = render(markdown);
        expect(back).toContain('<blockquote>');
        expect(back).toMatch(/<ul>\s*<li>one\s*<ol>\s*<li>inner<\/li>\s*<\/ol>\s*<\/li>\s*<li>two<\/li>\s*<\/ul>/);
        expect(back).toMatch(/a<br>\s*b/);
    });

    it('T-23 writes only http, https and mailto links and keeps their syntax closed', () => {
        expect(write({ html: '<p><a href="https://x.test/a?b=c">t</a></p>' }).trim()).toBe('[t](https://x.test/a?b=c)');
        expect(write({ html: '<p><a href="mailto:a@b.test">m</a></p>' }).trim()).toBe('[m](mailto:a@b.test)');
        for (const href of ['javascript:alert(1)', 'data:text/html,x', '/x']) {
            const out = write({ html: `<p><a href="${href}">txt</a></p>` });
            expect(out).not.toContain('](');
            expect(out).toContain('txt');
        }
        const tricky = write({ html: '<p><a href="https://x.test/a)b c">a]b</a></p>' }).trim();
        const rendered = render(tricky);
        expect(rendered.match(/<a /g)).toHaveLength(1);
        expect(rendered).toContain('>a]b</a>');
        expect(rendered).toMatch(/href="https:\/\/x\.test\/a(\)|%29)b(%20)c"/);
    });

    it('T-24 writes a mention as the public name without @, never the e-mail', () => {
        const bobby = write({ html: `<p>hi ${mention(U2, 'bob@corp.test')}</p>` });
        expect(bobby).toContain('bobby');
        expect(bobby).not.toContain('@');
        expect(bobby).not.toContain('bob@corp.test');

        const carol = write({ html: `<p>${mention(U3, 'carol@corp.test')}</p>` });
        expect(carol).toContain('A TaskView user');
        expect(carol).not.toContain('corp.test');

        const gone = write({ html: `<p>${mention(MISSING, 'ghost@corp.test')}</p>` });
        expect(gone).toContain('A TaskView user');
        expect(gone).not.toContain('ghost@corp.test');
    });

    it('T-25 escapes every Markdown and HTML control character in text', () => {
        const literal = '*a* _b_ `c` [d](e) # h > q + - | <script>x</script> ~~s~~ \\';
        const escapedHtml = literal.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const out = write({ html: `<p>${escapedHtml}</p>` });
        expect(out).not.toMatch(/<[a-zA-Z!/]/);
        expect(out).toContain('&lt;script&gt;');
        const rendered = render(out);
        for (const tag of ['<em>', '<strong>', '<code>', '<a ', '<h1>', '<blockquote>', '<script', '<s>', '<del>']) expect(rendered).not.toContain(tag);
        expect(rendered.match(/<p>/g)).toHaveLength(1);

        const ordered = write({ html: '<p>1. not a list</p>' });
        expect(render(ordered)).not.toContain('<ol>');
    });

    it('T-26 escapes GitLab quick actions outside code, and leaves other providers and code alone', () => {
        const html = '<p>/close</p><p>ok</p><p>a<br>/assign @x</p><p>  /label ~bug</p><pre><code>/close inside code</code></pre>';
        const gitlab = write({ html, provider: 'gitlab' });
        for (const line of linesOutsideFences(gitlab)) expect(line.trimStart().startsWith('/'), line).toBe(false);
        expect(gitlab).toMatch(/^\\\/close$/m);
        expect(gitlab).toMatch(/^\\\/assign @x$/m);
        expect(gitlab).toContain('\n/close inside code');

        const github = write({ html: '<p>/close</p>', provider: 'github' });
        expect(github.trim()).toBe('/close');
        const gitea = write({ html: '<p>/close</p>', provider: 'gitea' });
        expect(gitea.trim()).toBe('/close');
    });

    it('T-27 keeps the text of unknown tags, writes nothing for an empty paragraph and survives deep nesting', () => {
        expect(write({ html: '<div>x</div>' }).trim()).toBe('x');
        expect(write({ html: '<p></p>' }).trim()).toBe('');
        const deep = '<blockquote>'.repeat(200) + '<p>deep</p>' + '</blockquote>'.repeat(200);
        const started = performance.now();
        expect(() => write({ html: deep })).not.toThrow();
        expect(performance.now() - started).toBeLessThan(200);
    });

    it('T-28 keeps emoji and Cyrillic and decodes entities the user did not mean as markup', () => {
        expect(write({ html: '<p>привет 🎉</p>' }).trim()).toBe('привет 🎉');
        const lt = write({ html: '<p>&lt;b&gt;</p>' }).trim();
        expect(lt).toBe('&lt;b&gt;');
        expect(render(lt)).toContain('&lt;b&gt;');
        expect(write({ html: '<p>a &amp; b</p>' }).trim()).toBe('a & b');
    });
});
