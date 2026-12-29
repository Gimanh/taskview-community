import axios, { type AxiosInstance } from 'axios';
import http from 'http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions } from '../../../types/auth.types';
import {
    CommentSpecFixtures,
    captureBroadcasts,
    commentRow,
    commentsOfTask,
    insertImportedComment,
    insertIntegration,
    insertSentComment,
    rowCounts,
    settle,
    spyOutboundEnqueue,
    type CapturedBroadcast,
    type SpecAuth,
    type SpecMember,
    type SpecUser,
} from '../../integrations/__tests__/support';
import type { CommentDto } from '../types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1862;
const api: AxiosInstance = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
    timeout: 4000,
});

const { COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE } = GoalPermissions;
const COMMENT_KEYS = ['author', 'body', 'createdAt', 'decidedAt', 'deleted', 'editedAt', 'external', 'files', 'id', 'outbound', 'parentId', 'pinnedAt', 'replies', 'taskId'];
const EXTERNAL_KEYS = ['avatarUrl', 'login', 'provider', 'truncated', 'url'];
const LEAKS = ['integration', 'token', 'secret', 'webhook', 'installation', 'providerCommentId', 'providerUpdatedAt', 'origin', 'outboundIntegrationId', 'lockedUntil', 'attempt'];

type Wrapped<T> = { response: T };

const fx = new CommentSpecFixtures({ api, label: 'imported' });
let server: http.Server;
let goalId = 0;
let otherGoalId = 0;
let reader: SpecMember;
let writer: SpecMember;
let moderator: SpecMember;
let fullMod: SpecMember;
let noView: SpecMember;
let outsider: SpecUser;
let tokFull: SpecAuth;
let tokNoComment: SpecAuth;
let tokOtherGoal: SpecAuth;
let broadcasts: CapturedBroadcast[];
let enqueueSpy: Awaited<ReturnType<typeof spyOutboundEnqueue>>;

const patch = (id: number, auth: SpecAuth, body: Record<string, unknown> = { body: '<p>changed</p>' }) => api.patch(`/module/comments/${id}`, body, auth);
const remove = (id: number, auth: SpecAuth) => api.delete(`/module/comments/${id}`, auth);
const listOf = async (taskId: number, auth: SpecAuth = fx.owner) => {
    const response = await api.get<Wrapped<{ items: CommentDto[] }>>(`/module/comments/task/${taskId}`, auth);
    expect(response.status).toBe(200);
    return response.data.response.items;
};
const imported = (taskId: number, extra: Partial<Parameters<typeof insertImportedComment>[0]> = {}) =>
    insertImportedComment({ taskId, provider: 'github', providerCommentId: String(fx.run % 1_000_000 + Math.floor(Math.random() * 1_000_000)), ...extra });
const nativeComment = async (taskId: number, auth: SpecAuth = fx.owner) => {
    const response = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, { body: '<p>native</p>' }, auth);
    expect(response.status).toBe(200);
    return response.data.response;
};

describe('Imported comments on the comments side', () => {
    beforeAll(async () => {
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = '0';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        broadcasts = captureBroadcasts();
        enqueueSpy = await spyOutboundEnqueue();
        server = new App(port).listen();
        await fx.init();
        goalId = await fx.createGoal('comments-imported');
        otherGoalId = await fx.createGoal('comments-imported-other');
        reader = await fx.addMember({ label: 'reader', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW] });
        writer = await fx.addMember({ label: 'writer', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD] });
        moderator = await fx.addMember({ label: 'moderator', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_MANAGE] });
        fullMod = await fx.addMember({ label: 'fullmod', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE] });
        noView = await fx.addMember({ label: 'noview', goalId, permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_ADD] });
        outsider = await fx.createUser({ label: 'outsider' });
        tokFull = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE] });
        tokNoComment = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT] });
        tokOtherGoal = await fx.issueToken({ permissions: [COMPONENT_CAN_WATCH_CONTENT, COMMENT_CAN_VIEW, COMMENT_CAN_ADD, COMMENT_CAN_MANAGE], goalIds: [otherGoalId] });
    }, 60000);

    afterEach(() => {
        expect(enqueueSpy).not.toHaveBeenCalled();
    });

    afterAll(async () => {
        await fx.cleanup();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }, 30000);

    describe('read-only text', () => {
        it('T-50 refuses the owner an edit and names the provider; the comment stays as it was', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const before = await commentRow(id);

            const response = await patch(id, fx.owner);
            expect(response.status).toBe(409);
            expect(response.data).toBe('This comment is synced from GitHub: edit or delete it there');
            const after = await commentRow(id);
            expect(after.body).toBe(before.body);
            expect(after.edited_at).toBeNull();
        });

        it('T-51 refuses a delete to the owner and to moderators, without a broadcast', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const sent = broadcasts.length;
            for (const auth of [fx.owner, moderator.auth, fullMod.auth]) {
                const response = await remove(id, auth);
                expect(response.status).toBe(409);
            }
            expect((await commentRow(id)).deleted_at).toBeNull();
            await settle(200);
            expect(broadcasts.slice(sent).filter((b) => b.data.commentId === id)).toEqual([]);
        });

        it.each([
            ['gitlab', 'GitLab'],
            ['gitea', 'Gitea'],
            ['github', 'GitHub'],
        ] as const)('T-52 names %s in the refusal', async (provider, label) => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, { provider });
            const response = await patch(id, fx.owner);
            expect(response.status).toBe(409);
            expect(response.data).toBe(`This comment is synced from ${label}: edit or delete it there`);
        });

        it('T-52 names GitHub for a comment brought in by a GitHub App integration', async () => {
            await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `app/r-${fx.run}`, repoExternalId: `9${fx.run}`, authType: 'github_app', installationId: `8${fx.run}` });
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, { provider: 'github' });
            expect((await patch(id, fx.owner)).data).toBe('This comment is synced from GitHub: edit or delete it there');
        });

        it('T-53 refuses a full token the same way; a token of another project gets what it gets for a native comment', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const native = await nativeComment(taskId);

            const full = await patch(id, tokFull);
            expect(full.status).toBe(409);
            expect(full.data).toBe('This comment is synced from GitHub: edit or delete it there');

            const foreignImported = await patch(id, tokOtherGoal);
            const foreignNative = await patch(native.id, tokOtherGoal);
            expect(foreignImported.status).toBe(foreignNative.status);
            expect(foreignImported.status).not.toBe(409);
        });

        it('T-54 answers a reader, an outsider and an anonymous caller as for a native comment', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const native = await nativeComment(taskId);

            for (const auth of [reader.auth, outsider.auth]) {
                expect((await patch(id, auth)).status).toBe((await patch(native.id, auth)).status);
                expect((await remove(id, auth)).status).toBe((await remove(native.id, auth)).status);
            }
            expect((await patch(id, reader.auth)).status).toBe(403);
            expect((await api.patch(`/module/comments/${id}`, { body: '<p>x</p>' })).status).toBe(401);
            expect((await commentRow(native.id)).deleted_at).toBeNull();
        });

        it('T-55 keeps a native comment whose author left deletable, and a sent comment editable', async () => {
            const taskId = await fx.createTask(goalId);
            const orphan = await nativeComment(taskId);
            await Database.getInstance().query('UPDATE tv_comments.comments SET author_id = NULL WHERE id = $1', [orphan.id]);
            expect((await remove(orphan.id, fullMod.auth)).status).toBe(200);

            const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `o/sent-${fx.run}`, accessToken: 't' });
            const sent = await insertSentComment({ taskId, integrationId, authorId: fx.ownerId, status: 'failed', error: 'provider_error' });
            const edited = await patch(sent, fx.owner);
            expect(edited.status).toBe(200);
        });
    });

    describe('what people can do with an imported comment', () => {
        it('T-56 lets a writer reply with a native comment that stays in TaskView', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const reply = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, { body: '<p>reply</p>', parentId: id }, writer.auth);
            expect(reply.status).toBe(200);
            expect(reply.data.response).toMatchObject({ parentId: id, external: null, outbound: null });
            expect((await patch(reply.data.response.id, writer.auth, { body: '<p>reply 2</p>' })).status).toBe(200);
            expect((await remove(reply.data.response.id, writer.auth)).status).toBe(200);
        });

        it('T-57 lets a writer pin and decide it, and shows it in the pinned and decision lists', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            expect((await api.put(`/module/comments/${id}/pin`, { pinned: true }, writer.auth)).status).toBe(200);
            expect((await api.put(`/module/comments/${id}/decision`, { decided: true }, writer.auth)).status).toBe(200);

            const pinned = await api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/pinned`, writer.auth);
            const decisions = await api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/decisions`, writer.auth);
            expect(pinned.data.response.map((c) => [c.id, c.external?.provider])).toEqual([[id, 'github']]);
            expect(decisions.data.response.map((c) => [c.id, c.external?.provider])).toEqual([[id, 'github']]);

            expect((await api.put(`/module/comments/${id}/pin`, { pinned: false }, writer.auth)).status).toBe(200);
            expect((await api.put(`/module/comments/${id}/decision`, { decided: false }, writer.auth)).status).toBe(200);
            const row = await commentRow(id);
            expect([row.pinned_at, row.decided_at]).toEqual([null, null]);
        });

        it('T-58 refuses a reader pin, decision and reply', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            expect((await api.put(`/module/comments/${id}/pin`, { pinned: true }, reader.auth)).status).toBe(403);
            expect((await api.put(`/module/comments/${id}/decision`, { decided: true }, reader.auth)).status).toBe(403);
            expect((await api.post(`/module/comments/task/${taskId}`, { body: '<p>r</p>', parentId: id }, reader.auth)).status).toBe(403);
        });

        it('T-59 counts imported comments toward the pin limit', async () => {
            const taskId = await fx.createTask(goalId);
            const ids: number[] = [];
            for (let i = 0; i < 21; i++) ids.push(await imported(taskId));
            for (const id of ids.slice(0, 20)) expect((await api.put(`/module/comments/${id}/pin`, { pinned: true }, writer.auth)).status).toBe(200);
            const over = await api.put(`/module/comments/${ids[20]}/pin`, { pinned: true }, writer.auth);
            expect(over.status).toBeGreaterThanOrEqual(400);
            expect(over.status).toBeLessThan(500);
            expect((await commentRow(ids[20])).pinned_at).toBeNull();
        });
    });

    describe('response shape', () => {
        it('T-60 has the exact keys everywhere and leaks nothing about the integration', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, { providerCommentId: `60${fx.run % 100000}` });
            await nativeComment(taskId);
            await api.put(`/module/comments/${id}/pin`, { pinned: true }, fx.owner);
            await api.put(`/module/comments/${id}/decision`, { decided: true }, fx.owner);

            const items = await listOf(taskId);
            const one = (await api.get<Wrapped<CommentDto>>(`/module/comments/${id}`, fx.owner)).data.response;
            const pinned = (await api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/pinned`, fx.owner)).data.response;
            const decisions = (await api.get<Wrapped<CommentDto[]>>(`/module/comments/task/${taskId}/decisions`, fx.owner)).data.response;
            for (const item of [...items, one, ...pinned, ...decisions]) expect(Object.keys(item).sort()).toEqual(COMMENT_KEYS);

            const importedItem = items.find((item) => item.id === id)!;
            expect(importedItem.author).toBeNull();
            expect(importedItem.outbound).toBeNull();
            expect(Object.keys(importedItem.external!).sort()).toEqual(EXTERNAL_KEYS);
            const nativeItem = items.find((item) => item.id !== id)!;
            expect([nativeItem.external, nativeItem.outbound]).toEqual([null, null]);

            const json = JSON.stringify([items, one, pinned, decisions]);
            for (const word of LEAKS) expect(json).not.toContain(word);
        });

        it('T-61 shows the provider time and no edit time', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, { createdAt: '2020-01-02 03:04:05' });
            const item = (await listOf(taskId)).find((c) => c.id === id)!;
            expect(new Date(item.createdAt).toISOString()).toBe('2020-01-02T03:04:05.000Z');
            expect(item.editedAt).toBeNull();
        });

        it('T-62 shows a deleted root with replies as a placeholder and hides one without replies', async () => {
            const taskId = await fx.createTask(goalId);
            const withReply = await imported(taskId);
            const reply = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, { body: '<p>kept</p>', parentId: withReply }, fx.owner);
            const alone = await imported(taskId);
            await Database.getInstance().query(
                `UPDATE tv_comments.comments SET deleted_at = now(), body = '', body_text = '', external_login = '', external_avatar_url = NULL, external_url = NULL WHERE id = ANY($1)`,
                [[withReply, alone]],
            );

            const items = await listOf(taskId);
            expect(items.map((c) => c.id)).toEqual([withReply]);
            expect(items[0]).toMatchObject({
                deleted: true, body: '', author: null,
                external: { provider: 'github', login: '', avatarUrl: null, url: null, truncated: false },
            });
            expect(items[0].replies.map((r) => r.id)).toEqual([reply.data.response.id]);
        });

        it('T-63 refuses a reply to a deleted imported comment', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, { deleted: true });
            const response = await api.post(`/module/comments/task/${taskId}`, { body: '<p>r</p>', parentId: id }, fx.owner);
            expect(response.status).toBe(400);
            expect(response.data).toBe('The comment to reply to was not found');
        });
    });

    describe('mass assignment', () => {
        it('T-64 ignores provider, external and outbound fields on create', async () => {
            const taskId = await fx.createTask(goalId);
            const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `o/ma-${fx.run}`, accessToken: 't' });
            const response = await api.post<Wrapped<CommentDto>>(`/module/comments/task/${taskId}`, {
                body: '<p>n</p>', origin: 'provider', provider: 'github', providerCommentId: '1', externalLogin: 'x',
                externalAvatarUrl: 'https://avatars.githubusercontent.com/u/1', externalUrl: 'https://evil.example', providerTruncated: true,
                outboundStatus: 'posted', outboundIntegrationId: integrationId, outboundVersion: 9,
            }, fx.owner);
            expect(response.status).toBe(200);
            expect(response.data.response).toMatchObject({ external: null, outbound: null });
            const row = await commentRow(response.data.response.id);
            expect(row).toMatchObject({
                origin: null, provider: null, provider_comment_id: null, external_login: null, external_avatar_url: null, external_url: null,
                provider_truncated: false, outbound_status: null, outbound_integration_id: null, outbound_version: 0,
            });
        });

        it('T-65 keeps a native comment native on edit and an imported one read-only', async () => {
            const taskId = await fx.createTask(goalId);
            const native = await nativeComment(taskId);
            expect((await patch(native.id, fx.owner, { body: '<p>e</p>', origin: 'provider', provider: 'github', providerCommentId: '7' })).status).toBe(200);
            expect(await commentRow(native.id)).toMatchObject({ origin: null, provider: null, provider_comment_id: null });

            const id = await imported(taskId);
            expect((await patch(id, fx.owner, { body: '<p>e</p>', origin: null })).status).toBe(409);
        });
    });

    describe('who sees imported comments', () => {
        it('T-66 refuses a member without view, an outsider, a token without comment rights and the anonymous', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            const native = await nativeComment(taskId);
            const urls = [`/module/comments/task/${taskId}`, `/module/comments/${id}`, `/module/comments/task/${taskId}/pinned`, `/module/comments/task/${taskId}/decisions`];
            for (const url of urls) {
                expect((await api.get(url, noView.auth)).status).toBe(403);
                expect((await api.get(url, tokNoComment)).status).toBe(403);
                expect((await api.get(url)).status).toBe(401);
            }
            expect((await api.get(`/module/comments/${id}`, outsider.auth)).status).toBe((await api.get(`/module/comments/${native.id}`, outsider.auth)).status);
            expect((await api.get(`/module/comments/${id}`, tokOtherGoal)).status).toBe((await api.get(`/module/comments/${native.id}`, tokOtherGoal)).status);
            expect((await api.get(`/module/comments/${id}`, outsider.auth)).status).toBe(404);
        });

        it('T-67 shows it to a reader', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId);
            expect((await listOf(taskId, reader.auth)).map((c) => c.id)).toEqual([id]);
        });
    });

    describe('no side effects', () => {
        it('T-68 leaves no mention, notification or follow state behind', async () => {
            const taskId = await fx.createTask(goalId);
            const id = await imported(taskId, {
                body: `<p><span data-type="mention" data-id="${writer.id}" data-label="w" class="mention">@w</span> @${fx.ownerLogin}</p>`,
            });
            await listOf(taskId);
            await settle();
            expect(await rowCounts({ taskId, commentIds: [id] })).toEqual({ mentions: 0, notifications: 0, taskStates: 0 });
        });

        it('T-69 never offers an external login for a mention', async () => {
            const taskId = await fx.createTask(goalId);
            await imported(taskId, { login: `ext-login-${fx.run}` });
            const response = await api.get(`/module/comments/task/${taskId}/mentionable`, fx.owner);
            expect(response.status).toBe(200);
            expect(JSON.stringify(response.data)).not.toContain(`ext-login-${fx.run}`);
        });
    });

    describe('database guarantees', () => {
        const insertRaw = async (taskId: number, columns: Record<string, unknown>) => {
            const names = ['task_id', 'body', ...Object.keys(columns)];
            const values = [taskId, '<p>x</p>', ...Object.values(columns)];
            return Database.getInstance().query(
                `INSERT INTO tv_comments.comments (${names.join(', ')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
                values,
            );
        };
        const codeOf = async (promise: Promise<unknown>) => {
            try {
                await promise;
                return 'ok';
            } catch (e) {
                return (e as { code?: string }).code;
            }
        };

        it('T-70 enforces the shape of imported and sent rows', async () => {
            const taskId = await fx.createTask(goalId);
            const integrationId = await insertIntegration({ provider: 'github', projectId: goalId, repoFullName: `o/db-${fx.run}` });
            const invalid: Record<string, unknown>[] = [
                { origin: 'provider', provider: 'github', provider_comment_id: null },
                { origin: 'provider', provider: 'bitbucket', provider_comment_id: '1' },
                { origin: 'provider', provider: 'github', provider_comment_id: '2', author_id: fx.ownerId },
                { origin: null, provider: 'github' },
                { origin: 'taskview', provider: 'github', author_id: fx.ownerId, outbound_status: null },
                { origin: null, outbound_status: 'pending' },
                { origin: 'taskview', provider: 'github', author_id: fx.ownerId, outbound_status: 'weird' },
                { origin: 'taskview', provider: 'github', author_id: fx.ownerId, outbound_status: 'failed', outbound_error: 'x' },
            ];
            for (const columns of invalid) expect(await codeOf(insertRaw(taskId, columns)), JSON.stringify(columns)).toBe('23514');

            expect(await codeOf(insertRaw(taskId, { origin: 'provider', provider: 'github', provider_comment_id: '700' }))).toBe('ok');
            expect(await codeOf(insertRaw(taskId, {
                origin: 'taskview', provider: 'github', provider_comment_id: '700', author_id: fx.ownerId, outbound_status: 'posted', outbound_integration_id: integrationId,
            }))).toBe('23505');

            const otherTask = await fx.createTask(goalId);
            expect(await codeOf(insertRaw(otherTask, { origin: 'provider', provider: 'github', provider_comment_id: '700' }))).toBe('ok');
            for (let i = 0; i < 2; i++) {
                expect(await codeOf(insertRaw(taskId, { origin: 'taskview', provider: 'github', author_id: fx.ownerId, outbound_status: 'pending' }))).toBe('ok');
            }

            expect(await codeOf(Database.getInstance().query(`UPDATE tasks.integrations SET comment_events = 'other' WHERE id = $1`, [integrationId]))).toBe('23514');
            expect(await codeOf(Database.getInstance().query(`UPDATE tasks.integrations SET repo_visibility = 'secret' WHERE id = $1`, [integrationId]))).toBe('23514');
            expect(await codeOf(Database.getInstance().query(`UPDATE tasks.integrations SET comments_sync_state = 'odd' WHERE id = $1`, [integrationId]))).toBe('23514');
        });

        it('T-70 registers the permission in group 10 with descriptions in five locales', async () => {
            const result = await Database.getInstance().query<{ permission_group: number; description_locales: Record<string, string> }>(
                'SELECT permission_group, description_locales FROM tv_auth.permissions WHERE name = $1',
                ['comment_can_post_external'],
            );
            expect(result.rows).toHaveLength(1);
            expect(result.rows[0].permission_group).toBe(10);
            expect(result.rows[0].description_locales).toEqual({
                en: 'Post comments to the git provider. Send own comments to the linked GitHub, GitLab or Gitea issue.',
                ru: 'Отправка комментариев в git-провайдер. Отправлять свои комментарии в связанную issue GitHub, GitLab или Gitea.',
                de: 'Kommentare an den Git-Anbieter senden. Eigene Kommentare an das verknüpfte Issue in GitHub, GitLab oder Gitea senden.',
                es: 'Publicar comentarios en el proveedor git. Enviar los comentarios propios a la issue vinculada de GitHub, GitLab o Gitea.',
                'pt-BR': 'Publicar comentários no provedor git. Enviar os próprios comentários para a issue vinculada do GitHub, GitLab ou Gitea.',
            });
        });

        it('T-71 treats a row written without the new columns as an ordinary comment', async () => {
            const taskId = await fx.createTask(goalId);
            const inserted = await Database.getInstance().query<{ id: number }>(
                'INSERT INTO tv_comments.comments (task_id, author_id, body) VALUES ($1, $2, $3) RETURNING id',
                [taskId, fx.ownerId, '<p>old</p>'],
            );
            const id = inserted.rows[0].id;
            expect((await commentsOfTask(taskId))[0]).toMatchObject({ origin: null, outbound_version: 0, provider_truncated: false });
            const item = (await listOf(taskId))[0];
            expect([item.external, item.outbound]).toEqual([null, null]);
            expect((await patch(id, fx.owner)).status).toBe(200);
            expect((await remove(id, fx.owner)).status).toBe(200);
        });
    });
});
