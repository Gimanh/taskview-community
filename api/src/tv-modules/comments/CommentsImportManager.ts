import { eventBus } from '../../core/EventBus';
import { $logger } from '../../modules/logget';
import { CommentImportFormatter } from './CommentImportFormatter';
import { CommentOutboundMarker } from './CommentOutboundMarker';
import { CommentsConfig } from './CommentsConfig';
import { CommentsExternalRepository } from './CommentsExternalRepository';
import {
    COMMENT_IMPORT_MAX_PER_TASK,
    CommentEvents,
    type CommentImportApplyArgs,
    type CommentImportChanges,
    type CommentImportFormatItemArgs,
    type CommentImportFormattedItem,
    type CommentImportPrepareArgs,
    type CommentImportPrepared,
    type CommentImportResult,
    type CommentIdCompareArgs,
    type CommentImportWriteArgs,
} from './types';

export class CommentsImportManager {
    private readonly repository = new CommentsExternalRepository();

    async applyBatch(args: CommentImportApplyArgs): Promise<CommentImportResult> {
        const { maxBodyLength } = CommentsConfig.fromEnv();
        const known = new Map(
            (await this.repository.rowsByProviderIds({ taskId: args.taskId, provider: args.provider, providerCommentIds: args.comments.map((c) => c.id) }))
                .map((row) => [row.providerCommentId as string, row]),
        );
        const prepared = [...args.comments]
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || CommentsImportManager.compareIds({ a: a.id, b: b.id }))
            .map((source) => this.prepare({ source, args, maxBodyLength, existing: known.get(source.id) ?? null }));

        const changes = await this.repository.transaction((tx) => this.write({ tx, args, prepared, maxBodyLength }));
        // Awaited, so a webhook is answered only once its viewers have been told
        if (changes.changed) {
            await eventBus.emitAndWait(CommentEvents.ExternalChanged, {
                goalId: args.goalId,
                taskId: args.taskId,
                rootIds: [...changes.rootIds],
                marksChanged: changes.marksChanged,
            });
        }
        const { rootIds: _rootIds, marksChanged: _marksChanged, ...result } = changes;
        return result;
    }

    private prepare(args: CommentImportPrepareArgs): CommentImportPrepared {
        const { source, args: apply, existing } = args;
        const login = source.login === null ? null : CommentImportFormatter.normalizeLogin(source.login);
        const changed =
            !existing ||
            (existing.origin === 'provider' &&
                existing.deletedAt === null &&
                (existing.providerUpdatedAt === null || existing.providerUpdatedAt.getTime() < source.updatedAt.getTime()));
        const item: CommentImportPrepared = {
            ...source,
            formatted: null,
            url: apply.commentUrl(source.id),
            login,
            avatarUrl: login === null ? null : CommentImportFormatter.normalizeAvatar({ url: source.avatarUrl, baseUrl: apply.baseUrl }),
            adoptCommentId: existing ? null : CommentOutboundMarker.find({ body: source.markdown, taskId: apply.taskId }),
        };
        return changed ? this.formatted({ item, args: apply, maxBodyLength: args.maxBodyLength }) : item;
    }

    private formatted(args: CommentImportFormatItemArgs): CommentImportFormattedItem {
        const formatted =
            args.item.formatted ??
            CommentImportFormatter.format({
                markdown: args.item.markdown,
                provider: args.args.provider,
                maxBodyLength: args.maxBodyLength,
                linkBase: args.args.links.linkBase,
                projectLinkBase: args.args.links.projectLinkBase,
            });
        args.item.formatted = formatted;
        return { ...args.item, formatted };
    }

    private async write(args: CommentImportWriteArgs): Promise<CommentImportChanges> {
        const { tx, args: apply } = args;
        const changes: CommentImportChanges = {
            imported: 0,
            updated: 0,
            deleted: 0,
            capped: false,
            adoptedNeedingRun: [],
            changed: false,
            rootIds: new Set<number>(),
            marksChanged: false,
        };
        if (!(await this.repository.lockTask({ tx, taskId: apply.taskId }))) return changes;
        if (!(await this.repository.stillLinked({ tx, taskId: apply.taskId, integrationId: apply.integrationId }))) return changes;

        const ids = [...new Set([...args.prepared.map((item) => item.id), ...apply.deletedIds])];
        const rows = new Map(
            (await this.repository.rowsByProviderIds({ tx, taskId: apply.taskId, provider: apply.provider, providerCommentIds: ids })).map((row) => [
                row.providerCommentId as string,
                row,
            ]),
        );
        let importedCount: number | null = null;
        const roomForMore = async (): Promise<boolean> => {
            importedCount ??= await this.repository.importedCount({ tx, taskId: apply.taskId });
            return importedCount < COMMENT_IMPORT_MAX_PER_TASK;
        };

        for (const item of args.prepared) {
            const existing = rows.get(item.id);
            if (existing) {
                if (existing.origin !== 'provider' || existing.deletedAt !== null) continue;
                if (existing.providerUpdatedAt !== null && existing.providerUpdatedAt.getTime() >= item.updatedAt.getTime()) continue;
                const updated = await this.repository.updateImported({
                    tx,
                    row: existing,
                    item: this.formatted({ item, args: apply, maxBodyLength: args.maxBodyLength }),
                });
                if (!updated) continue;
                rows.set(item.id, updated);
                if (updated.body !== existing.body) {
                    changes.updated++;
                    changes.rootIds.add(updated.id);
                    if (existing.pinnedAt !== null || existing.decidedAt !== null) changes.marksChanged = true;
                }
                continue;
            }

            if (item.adoptCommentId !== null) {
                const adopted = await this.repository.adopt({
                    tx,
                    commentId: item.adoptCommentId,
                    taskId: apply.taskId,
                    provider: apply.provider,
                    providerCommentId: item.id,
                    url: item.url,
                });
                if (adopted) {
                    rows.set(item.id, adopted);
                    changes.rootIds.add(adopted.parentId ?? adopted.id);
                    if (adopted.deletedAt !== null || adopted.outboundVersion > (adopted.outboundPostedVersion ?? 0)) {
                        changes.adoptedNeedingRun.push(adopted.id);
                    }
                    continue;
                }
            }

            if (!(await roomForMore())) {
                changes.capped = true;
                $logger.warn({ taskId: apply.taskId, providerCommentId: item.id }, '[comments] imported comment dropped: the task is at its cap');
                continue;
            }
            const inserted = await this.repository.insertImported({
                tx,
                taskId: apply.taskId,
                provider: apply.provider,
                item: this.formatted({ item, args: apply, maxBodyLength: args.maxBodyLength }),
            });
            if (!inserted) continue;
            rows.set(item.id, inserted);
            if (importedCount !== null) importedCount++;
            changes.imported++;
            changes.rootIds.add(inserted.id);
        }

        for (const providerCommentId of apply.deletedIds) {
            const existing = rows.get(providerCommentId);
            if (!existing) {
                await this.repository.insertTombstone({ tx, taskId: apply.taskId, provider: apply.provider, providerCommentId });
                continue;
            }
            if (existing.deletedAt !== null) continue;
            if (existing.origin === 'provider') {
                await this.repository.tombstone({ tx, commentId: existing.id });
                changes.deleted++;
                changes.rootIds.add(existing.id);
                if (existing.pinnedAt !== null || existing.decidedAt !== null) changes.marksChanged = true;
                continue;
            }
            const marked = await this.repository.markDeletedRemote({ tx, commentId: existing.id });
            if (marked) changes.rootIds.add(marked.parentId ?? marked.id);
        }

        changes.changed = changes.rootIds.size > 0 || changes.marksChanged;
        return changes;
    }

    private static compareIds(args: CommentIdCompareArgs): number {
        const { a, b } = args;
        return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
    }
}
