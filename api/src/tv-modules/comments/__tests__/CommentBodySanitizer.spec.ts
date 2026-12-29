import { describe, expect, it } from 'vitest';
import { CommentBodySanitizer } from '../CommentBodySanitizer';

const mentionable = new Map([[5, 'anna@example.com']]);
const clean = (html: string) => CommentBodySanitizer.sanitize({ html, mentionable });

describe('CommentBodySanitizer', () => {
    it('keeps the formatting a comment can have', () => {
        const html = '<p><strong>b</strong> <em>i</em> <u>u</u> <s>s</s> <code>c</code></p><ul><li><p>one</p></li></ul><ol><li><p>two</p></li></ol><blockquote><p>q</p></blockquote><pre><code>x</code></pre>';
        expect(clean(html).html).toBe(html);
    });

    it('removes scripts, event handlers, styles and embedded content', () => {
        const { html } = clean(
            '<p onclick="steal()" style="color:red">hi<script>alert(1)</script><img src="x" onerror="alert(1)"><iframe src="https://evil.test"></iframe><style>p{}</style></p>'
        );
        expect(html).toBe('<p>hi</p>');
    });

    it('drops link targets that are not http, https or mailto', () => {
        const { html } = clean(
            '<p><a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a><a href="//evil.test">c</a><a href="https://ok.test" onclick="x()">d</a><a href="mailto:a@b.c">e</a></p>'
        );
        expect(html).not.toContain('javascript:');
        expect(html).not.toContain('data:');
        expect(html).not.toContain('evil.test');
        expect(html).not.toContain('onclick');
        expect(html).toContain('<a href="https://ok.test/" target="_blank" rel="noopener noreferrer nofollow">d</a>');
        expect(html).toContain('<a href="mailto:a@b.c" target="_blank" rel="noopener noreferrer nofollow">e</a>');
    });

    it('B14 drops http: and https: targets without // and stores the normalised URL', () => {
        const { html } = clean('<p><a href="https:relative">a</a><a href="http:evil.test">b</a><a href="https:/x.test">c</a><a href="HTTPS://Ok.TEST/a/../b">d</a></p>');
        expect(html).not.toContain('relative');
        expect(html).not.toContain('evil.test');
        expect(html).not.toContain('https:/x.test');
        expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['https://ok.test/b']);
    });

    it('keeps a mention of a known user and writes the name itself', () => {
        const result = clean('<p>Hi <span data-type="mention" data-id="5" data-label="CEO" class="mention">@CEO</span></p>');
        expect(result.html).toBe('<p>Hi <span data-type="mention" data-id="5" data-label="anna@example.com" class="mention">@anna@example.com</span></p>');
        expect(result.mentionedUserIds).toEqual([5]);
    });

    it('turns a mention of an unknown user into plain text', () => {
        const result = clean('<p>Hi <span data-type="mention" data-id="77" data-label="bob" class="mention">@bob</span></p>');
        expect(result.html).toBe('<p>Hi @bob</p>');
        expect(result.mentionedUserIds).toEqual([]);
    });

    it('keeps the markup balanced after dropping a mention that is followed by other elements', () => {
        const { html } = clean(
            '<p>see <span data-type="mention" data-id="77">@nobody</span><a href="https://x.test/login">here</a> rest</p><p>second</p>'
        );
        expect(html).toBe(
            '<p>see @nobody<a href="https://x.test/login" target="_blank" rel="noopener noreferrer nofollow">here</a> rest</p><p>second</p>'
        );
    });

    it('keeps nothing but the name inside a mention', () => {
        const result = clean('<p><span data-type="mention" data-id="5">@a<br>b<a href="https://x.test">q</a></span> tail</p>');
        expect(result.html).toBe('<p><span data-type="mention" data-id="5" data-label="anna@example.com" class="mention">@anna@example.com</span> tail</p>');
        expect(result.mentionedUserIds).toEqual([5]);
    });

    it('keeps the text between two mentions', () => {
        const mention = '<span data-type="mention" data-id="5">@x</span>';
        const label = '<span data-type="mention" data-id="5" data-label="anna@example.com" class="mention">@anna@example.com</span>';
        expect(clean(`<p>${mention} and ${mention}</p>`).html).toBe(`<p>${label} and ${label}</p>`);
    });

    it('drops the empty paragraph and the line break an editor leaves at the end', () => {
        expect(clean('<p>text<br></p><p></p><p><br></p>').html).toBe('<p>text</p>');
        expect(clean('<p>one</p><p></p><p>two</p>').html).toBe('<p>one</p><p></p><p>two</p>');
        expect(clean('<p></p>').textLength).toBe(0);
    });

    it('trims a long tail of empty paragraphs without slowing down', () => {
        const started = performance.now();
        expect(clean(`<p>x</p>${'<p>   </p> '.repeat(9000)}`).html).toBe('<p>x</p>');
        expect(clean(`${'<p>   </p> '.repeat(9000)}x`).html.endsWith('x')).toBe(true);
        expect(performance.now() - started).toBeLessThan(1000);
    });

    it('removes NUL characters', () => {
        expect(clean('<p>a\u0000b</p>').html).toBe('<p>ab</p>');
    });

    it('unwraps a span that is not a mention', () => {
        expect(clean('<p><span class="mention" style="color:red">plain</span></p>').html).toBe('<p>plain</p>');
    });

    it('lists a user mentioned twice once', () => {
        const mention = '<span data-type="mention" data-id="5">@x</span>';
        expect(clean(`<p>${mention} ${mention}</p>`).mentionedUserIds).toEqual([5]);
    });

    it('counts the text without the markup', () => {
        expect(clean('<p><strong>abc</strong></p><p>de</p>').textLength).toBe(5);
        expect(clean('<p>a &amp; b &lt; c</p>').textLength).toBe(9);
        expect(clean('<p></p><p>   </p>').textLength).toBe(0);
    });
});
