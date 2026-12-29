import { CommentMarkdownWriter } from './CommentMarkdownWriter';
import { CommentOutboundMarker } from './CommentOutboundMarker';
import { CommentPublicName } from './CommentPublicName';
import type {
    CommentOutboundBodyArgs,
    CommentOutboundComposeArgs,
    CommentOutboundCutArgs,
    CommentOutboundParent,
    CommentOutboundQuoteArgs,
    CommentOutboundVisibleParent,
} from './types';

// The text a TaskView comment is posted with. Provider-side texts are English: the readers' language is unknown
export class CommentOutboundComposer {
    // GitHub takes 65,536 characters; the author line, the quote and the marker fit in the rest
    static readonly MAX_BODY_LENGTH = 60_000;
    private static readonly QUOTE_LENGTH = 300;
    private static readonly CONTINUED = '_… continued in TaskView_';
    private static readonly TASKVIEW_PARENT = 'Replying to a comment in TaskView';
    private static readonly ZERO_WIDTH_SPACE = '​';
    private static readonly FENCE_START = /^(`{3,})/;

    static compose(args: CommentOutboundComposeArgs): string {
        const name = CommentMarkdownWriter.escapeText(CommentPublicName.of({ login: args.authorLogin }));
        const head = [`**${name}** via TaskView`];
        const parent = args.parent ? CommentOutboundComposer.visibleParent(args.parent) : null;
        if (parent) {
            const label = CommentMarkdownWriter.escapeText(parent.label);
            head.push(`Replying to ${CommentMarkdownWriter.link({ text: label, href: parent.url })}:`);
            const quote = CommentOutboundComposer.quote({ parent, provider: args.provider, mentionLogins: args.mentionLogins });
            if (quote !== '') head.push(`> ${quote}`);
        } else if (args.parent) {
            head.push(CommentOutboundComposer.TASKVIEW_PARENT);
        }

        const sections = [head.join('\n')];
        const body = CommentOutboundComposer.body({ html: args.html, provider: args.provider, mentionLogins: args.mentionLogins });
        if (body !== '') sections.push(body);
        if (args.fileCount > 0) sections.push(`_${args.fileCount} attachment${args.fileCount === 1 ? '' : 's'} in TaskView_`);
        sections.push(CommentOutboundMarker.build({ taskId: args.taskId, commentId: args.commentId }));
        return sections.join('\n\n');
    }

    // Only a parent already on the provider is quoted and linked: a TaskView-only comment stays private
    private static visibleParent(parent: CommentOutboundParent): CommentOutboundVisibleParent | null {
        if (!parent.externalUrl) return null;
        if (parent.origin === 'provider') {
            return { label: parent.externalLogin ?? '', url: parent.externalUrl, html: parent.html, imported: true };
        }
        if (parent.origin === 'taskview' && parent.outboundStatus === 'posted') {
            return { label: CommentPublicName.of({ login: parent.authorLogin }), url: parent.externalUrl, html: parent.html, imported: false };
        }
        return null;
    }

    private static quote(args: CommentOutboundQuoteArgs): string {
        const markdown = CommentMarkdownWriter.write({ html: args.parent.html, provider: args.provider, mentionLogins: args.mentionLogins });
        const line = markdown.replace(/\s*\n+\s*/g, ' ').trim();
        const inert = args.parent.imported ? line.replace(/@(?!\u200B)/g, `@${CommentOutboundComposer.ZERO_WIDTH_SPACE}`) : line;
        if (inert.length <= CommentOutboundComposer.QUOTE_LENGTH) return inert;
        return `${CommentOutboundComposer.withoutDanglingEscape(inert.slice(0, CommentOutboundComposer.QUOTE_LENGTH - 1).trimEnd())}…`;
    }

    private static body(args: CommentOutboundBodyArgs): string {
        const blocks = CommentMarkdownWriter.blocks(args);
        const whole = blocks.join('\n\n');
        if (whole.length <= CommentOutboundComposer.MAX_BODY_LENGTH) return whole;

        const room = CommentOutboundComposer.MAX_BODY_LENGTH - CommentOutboundComposer.CONTINUED.length - 2;
        const kept: string[] = [];
        let length = 0;
        for (const block of blocks) {
            const added = (kept.length > 0 ? 2 : 0) + block.length;
            if (length + added > room) break;
            kept.push(block);
            length += added;
        }
        if (kept.length === 0) kept.push(CommentOutboundComposer.cutBlock({ block: blocks[0], room }));
        return [...kept, CommentOutboundComposer.CONTINUED].join('\n\n');
    }

    private static cutBlock(args: CommentOutboundCutArgs): string {
        const { block, room } = args;
        const fence = CommentOutboundComposer.FENCE_START.exec(block)?.[1] ?? null;
        const limit = fence ? room - fence.length - 1 : room;
        const head = block.slice(0, limit);
        const boundary = Math.max(head.lastIndexOf('\n'), head.lastIndexOf(' '));
        const cut = CommentOutboundComposer.withoutDanglingEscape((boundary > 0 ? head.slice(0, boundary) : head).trimEnd());
        return fence ? `${cut}\n${fence}` : cut;
    }

    private static withoutDanglingEscape(text: string): string {
        const trailing = /\\+$/.exec(text)?.[0].length ?? 0;
        return trailing % 2 === 1 ? text.slice(0, -1) : text;
    }
}
