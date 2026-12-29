import MarkdownIt from 'markdown-it';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommentOutboundComposer } from '../CommentOutboundComposer';
import { CommentOutboundMarker } from '../CommentOutboundMarker';
import { CommentPublicName } from '../CommentPublicName';

type Provider = 'github' | 'gitlab' | 'gitea';
type ParentCase = {
    origin: 'provider' | 'taskview' | null;
    outboundStatus: 'pending' | 'posted' | 'failed' | 'deleted_remote' | null;
    externalLogin: string | null;
    externalUrl: string | null;
    authorLogin: string | null;
    html: string;
};
type ComposeCase = {
    commentId?: number;
    taskId?: number;
    provider?: Provider;
    authorLogin?: string;
    html?: string;
    fileCount?: number;
    mentionLogins?: Map<number, string>;
    parent?: ParentCase | null;
};

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;
const MARKER_LINE = /^<!-- taskview:(\d+):([0-9a-f]{24}) -->$/;
const EMAIL = /[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}/i;
const md = new MarkdownIt({ html: false, breaks: true });

const compose = (args: ComposeCase = {}) =>
    CommentOutboundComposer.compose({
        commentId: args.commentId ?? 42,
        taskId: args.taskId ?? 7,
        provider: args.provider ?? 'github',
        authorLogin: args.authorLogin ?? 'alice',
        html: args.html ?? '<p>Hi</p>',
        fileCount: args.fileCount ?? 0,
        mentionLogins: args.mentionLogins ?? new Map(),
        parent: args.parent ?? null,
    });
const lines = (text: string) => text.split('\n');
const withoutMarker = (text: string) => lines(text).filter((line) => !MARKER_LINE.test(line)).join('\n');
const mention = (id: number, label: string) => `<span data-type="mention" data-id="${id}" data-label="${label}" class="mention">@${label}</span>`;

const importedParent = (html: string): ParentCase => ({
    origin: 'provider', outboundStatus: null, externalLogin: 'octocat', externalUrl: 'https://github.com/o/r/issues/1#issuecomment-9', authorLogin: null, html,
});
const taskviewParent = (status: ParentCase['outboundStatus'], html = '<p>parent text secret</p>'): ParentCase => ({
    origin: status ? 'taskview' : null, outboundStatus: status, externalLogin: null,
    externalUrl: status === 'posted' ? 'https://github.com/o/r/issues/1#issuecomment-55' : null, authorLogin: 'bob', html,
});

describe('CommentPublicName', () => {
    it('T-30 uses the login, and a neutral name for anything that looks like an e-mail or is empty', () => {
        expect(CommentPublicName.of({ login: 'alice' })).toBe('alice');
        for (const login of ['a@b.c', '@alice', '', '\u0000\u0007']) expect(CommentPublicName.of({ login }), login).toBe('A TaskView user');
        expect(CommentPublicName.of({ login: 'a\u0000b\u001Fc' })).toBe('abc');
        expect(CommentPublicName.of({ login: 'n'.repeat(100) })).toHaveLength(64);
    });
});

describe('CommentOutboundMarker', () => {
    const TASK = 7;
    const build = (commentId: number, taskId = TASK) => CommentOutboundMarker.build({ taskId, commentId });
    const find = (body: string, taskId = TASK) => CommentOutboundMarker.find({ body, taskId });

    afterEach(() => {
        process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
        vi.resetModules();
    });

    it('T-38 is deterministic per task, comment and key', async () => {
        const marker = build(42);
        expect(marker).toMatch(MARKER_LINE);
        expect(build(42)).toBe(marker);
        expect(build(43)).not.toBe(marker.replace(':42:', ':43:'));
        expect(find(`text\n${marker}`)).toBe(42);

        process.env.ENCRYPTION_KEY = 'cd'.repeat(32);
        vi.resetModules();
        const { CommentOutboundMarker: underOtherKey } = await import('../CommentOutboundMarker');
        expect(underOtherKey.build({ taskId: TASK, commentId: 42 })).not.toBe(marker);
        expect(underOtherKey.find({ body: marker, taskId: TASK })).toBeNull();
    });

    it('T-38 B10 binds the marker to its task: the same comment id under another task is refused', () => {
        const marker = build(42, TASK);
        expect(build(42, TASK + 1)).not.toBe(marker);
        expect(find(marker, TASK)).toBe(42);
        expect(find(marker, TASK + 1)).toBeNull();
        expect(find(build(42, TASK + 1), TASK)).toBeNull();
    });

    it('T-38 refuses a tampered, foreign, malformed or uppercase mac', () => {
        const marker = build(42);
        const mac = marker.match(MARKER_LINE)![2];
        const flipped = mac.slice(0, -1) + (mac.endsWith('0') ? '1' : '0');
        const foreign = build(43).match(MARKER_LINE)![2];
        for (const body of [
            `<!-- taskview:42:${flipped} -->`,
            `<!-- taskview:42:${foreign} -->`,
            `<!-- taskview:42:${mac.slice(0, 23)} -->`,
            `<!-- taskview:42:${mac}a -->`,
            `<!-- taskview:42:${mac.toUpperCase()} -->`,
            `<!--taskview:42:${mac}-->`,
            `prefix <!-- taskview:42:${mac} -->`,
        ]) {
            expect(find(body), body).toBeNull();
        }
    });

    it('T-38 accepts the marker on any line and lets the last matching line win (G-12)', () => {
        const m42 = build(42);
        const m43 = build(43);
        expect(find(`${m42}\nmore text after`)).toBe(42);
        expect(find(`  ${m42}  \n`)).toBe(42);
        expect(find(`${m42}\n${m43}`)).toBe(43);
    });
});

describe('CommentOutboundComposer', () => {
    it('T-31 starts with the author line, carries the body and ends with the marker', () => {
        const text = compose({ commentId: 42 });
        const all = lines(text.trimEnd());
        expect(all[0]).toBe('**alice** via TaskView');
        expect(text).toContain('Hi');
        expect(all.at(-1)).toMatch(MARKER_LINE);
        expect(all.at(-1)).toBe(CommentOutboundMarker.build({ taskId: 7, commentId: 42 }));
        expect(compose({ commentId: 42, taskId: 8 }).trimEnd().split('\n').at(-1)).toBe(CommentOutboundMarker.build({ taskId: 8, commentId: 42 }));

        const hidden = compose({ authorLogin: 'alice@corp.test' });
        expect(lines(hidden)[0]).toBe('**A TaskView user** via TaskView');
        expect(hidden).not.toContain('alice@corp.test');
        expect(hidden).not.toContain('@corp');
    });

    it('T-32 escapes the public name inside the bold author line (G-14)', () => {
        expect(md.renderInline(lines(compose({ authorLogin: 'a*b_c' }))[0])).toBe('<strong>a*b_c</strong> via TaskView');
        expect(md.renderInline(lines(compose({ authorLogin: 'x]y' }))[0])).toBe('<strong>x]y</strong> via TaskView');
    });

    it('T-33 publishes no e-mail address anywhere', () => {
        const text = compose({
            authorLogin: 'author@corp.test',
            html: `<p>ping ${mention(1, 'm1@corp.test')} and ${mention(2, 'm2@corp.test')} about m3@corp-files</p>`,
            mentionLogins: new Map([[1, 'm1@corp.test'], [2, 'm2@corp.test']]),
            fileCount: 2,
        });
        expect(withoutMarker(text)).not.toMatch(EMAIL);
        expect(text).not.toMatch(/@[A-Za-z]/);
    });

    it('T-34 counts attachments without naming or linking them', () => {
        expect(compose({ fileCount: 1 })).toContain('_1 attachment in TaskView_');
        expect(compose({ fileCount: 3 })).toContain('_3 attachments in TaskView_');
        const none = compose({ fileCount: 0 });
        expect(none).not.toContain('attachment');
        for (const text of [compose({ fileCount: 1 }), compose({ fileCount: 3 })]) {
            expect(text).not.toContain('/module/files');
            expect(text).not.toMatch(/https?:\/\/[^\s)]*localhost|taskview\.tech/);
        }
    });

    it('T-35 quotes and links only a parent that is already on the provider', () => {
        const longText = Array.from({ length: 10 }, (_, i) => `line ${i} ${'q'.repeat(60)}`).join('<br>');
        const imported = compose({ parent: importedParent(`<p>${longText}</p>`) });
        const importedLines = lines(imported);
        const replyIndex = importedLines.indexOf('Replying to [octocat](https://github.com/o/r/issues/1#issuecomment-9):');
        expect(replyIndex).toBeGreaterThan(0);
        const quote = importedLines[replyIndex + 1];
        expect(quote.startsWith('> ')).toBe(true);
        expect(quote.length - 2).toBeLessThanOrEqual(300);
        expect(quote).toContain('line 0');

        const posted = compose({ parent: taskviewParent('posted', '<p>posted parent</p>') });
        expect(posted).toContain('Replying to [bob](https://github.com/o/r/issues/1#issuecomment-55):');
        expect(posted).toMatch(/^> posted parent/m);

        for (const parent of [taskviewParent(null), taskviewParent('pending'), taskviewParent('failed'), taskviewParent('deleted_remote')]) {
            const text = compose({ parent });
            expect(lines(text)).toContain('Replying to a comment in TaskView');
            expect(text).not.toMatch(/^>/m);
            expect(text).not.toContain('parent text secret');
            expect(text).not.toContain('Replying to [');
        }
    });

    it('T-36 builds the quote from the parent body with mentions resolved, never from the stored e-mail text (G-1)', () => {
        const text = compose({
            parent: taskviewParent('posted', `<p>ask ${mention(9, 'dave@corp.test')} please</p>`),
            mentionLogins: new Map([[9, 'dave@corp.test']]),
        });
        expect(text).not.toContain('dave@corp.test');
        expect(text).toMatch(/^> ask A TaskView user please/m);
    });

    it('T-37 quotes provider text as inert literal text and defuses provider mentions (G-2)', () => {
        const text = compose({ parent: importedParent('<p>**x** [y](javascript:z) &lt;script&gt; @octocat please</p>') });
        const quote = lines(text).find((line) => line.startsWith('> '))!;
        const rendered = md.render(quote);
        expect(rendered).not.toContain('<strong>');
        expect(rendered).not.toContain('<a ');
        expect(rendered).not.toContain('<script');
        expect(quote).not.toMatch(/(^|\s)@octocat/);
        expect(quote).toContain('@\u200Boctocat');

        const typed = compose({ html: '<p>cc @octocat</p>' });
        expect(typed).toContain('@octocat');

        const gitlab = compose({ provider: 'gitlab', parent: importedParent('<p>/close now</p>') });
        for (const line of lines(gitlab)) expect(line.replace(/^>\s*/, '').startsWith('/'), line).toBe(false);
    });

    it('T-39 cuts a body above 60,000 characters at a block boundary and keeps the marker last', () => {
        const paragraph = 'p'.repeat(999);
        const long = compose({ html: Array.from({ length: 70 }, () => `<p>${paragraph}</p>`).join('') + '<pre><code>tail</code></pre>' });
        expect(long.length).toBeLessThanOrEqual(65_536);
        const all = lines(long.trimEnd());
        expect(all.at(-1)).toMatch(MARKER_LINE);
        expect(all.filter((line) => line.trim().length > 0).at(-2)).toBe('_… continued in TaskView_');
        expect((long.match(/```/g) ?? []).length % 2).toBe(0);
        expect(long).not.toMatch(/continued in TaskView_?\]\(/);
    });

    it('T-39 does not cut at exactly 60,000 characters of Markdown and cuts at 60,001', () => {
        const exact = compose({ html: `<p>${'e'.repeat(60_000)}</p>` });
        expect(exact).not.toContain('continued in TaskView');
        const over = compose({ html: `<p>${'e'.repeat(29_999)}</p><p>${'f'.repeat(30_000)}</p>` });
        expect(over).toContain('continued in TaskView');
    });

    it('T-40 does not depend on the locale', () => {
        const before = compose({ fileCount: 2, parent: taskviewParent(null) });
        const lang = process.env.LANG;
        process.env.LANG = 'ru_RU.UTF-8';
        try {
            expect(compose({ fileCount: 2, parent: taskviewParent(null) })).toBe(before);
        } finally {
            process.env.LANG = lang;
        }
    });

    it.each([
        '<p>*a* _b_ `c` [d](e) # h &gt; q + - | &lt;script&gt;x&lt;/script&gt; ~~s~~ \\</p>',
        '<p>&lt;img src=x onerror=alert(1)&gt;</p>',
        '<p>&lt;!-- taskview:1:000000000000000000000000 --&gt;</p>',
    ])('T-41 emits no raw HTML apart from the marker for %j', (html) => {
        const text = compose({ html });
        expect(withoutMarker(text)).not.toMatch(/<[a-zA-Z!/]/);
        expect(CommentOutboundMarker.find({ body: text, taskId: 7 })).toBe(42);
    });

    it('T-42 escapes GitLab quick actions in the body and the quote, never in the author line or the marker', () => {
        const text = compose({ provider: 'gitlab', authorLogin: 'alice', html: '<p>/close</p>', parent: importedParent('<p>/reopen</p>') });
        const all = lines(text.trimEnd());
        expect(all[0]).toBe('**alice** via TaskView');
        expect(all.at(-1)).toMatch(MARKER_LINE);
        expect(text).toMatch(/^\\\/close$/m);
        for (const line of all) expect(line.replace(/^>\s*/, '').trimStart().startsWith('/'), line).toBe(false);
    });

    it('T-42 B3 escapes a quick action hidden behind an inline code span with backticks and line breaks', () => {
        const text = compose({ provider: 'gitlab', html: '<p><code>``</code><br>/close<br>/move other/proj</p>' });
        const body = lines(withoutMarker(text)).slice(1);
        for (const line of body) expect(line.trimStart().startsWith('/'), line).toBe(false);
        expect(text).toContain('\\/close');
        expect(text).toContain('\\/move other/proj');
    });

    it('T-42 B3 escapes quick actions in lists, quotes and headings too, and leaves fenced code untouched', () => {
        const text = compose({
            provider: 'gitlab',
            html: '<ul><li>/close</li></ul><blockquote><p>/reopen</p></blockquote><h2>/label ~x</h2><pre><code>/close\n  /assign me</code></pre>',
        });
        expect(text).toMatch(/^```[a-z]*\n\/close\n {2}\/assign me\n```$/m);
        const outsideCode = text.replace(/```[\s\S]*?```/g, '');
        for (const line of lines(outsideCode)) expect(line.trimStart().startsWith('/'), line).toBe(false);
        expect(text).toContain('\\/reopen');
        expect(text).toMatch(/^\\\/label /m);
    });

    it('T-42 B3 leaves a GitHub or Gitea body with leading slashes as typed', () => {
        for (const provider of ['github', 'gitea'] as const) {
            expect(compose({ provider, html: '<p>/close</p>' })).toMatch(/^\/close$/m);
        }
    });
});
