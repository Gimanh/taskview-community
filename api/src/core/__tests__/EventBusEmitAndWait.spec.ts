import { describe, expect, it, vi } from 'vitest';
import { eventBus } from '../EventBus';

vi.mock('../../modules/logget', () => ({ $logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() } }));

const payload = { taskId: 1, goalId: 1, initiatorId: 1 };

describe('eventBus.emitAndWait', () => {
    it('resolves only after every handler of the event has finished', async () => {
        const finished: string[] = [];
        eventBus.on('task.deleted', async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            finished.push('slow');
        });
        eventBus.on('task.deleted', () => {
            finished.push('sync');
        });

        await eventBus.emitAndWait('task.deleted', payload);

        expect(finished).toEqual(['sync', 'slow']);
    });

    it('resolves when a handler fails, without stopping the others', async () => {
        const finished: string[] = [];
        eventBus.on('task.deleted', async () => {
            throw new Error('handler failed');
        });
        eventBus.on('task.deleted', () => {
            throw new Error('sync handler failed');
        });
        eventBus.on('task.deleted', async () => {
            finished.push('after the failures');
        });

        await expect(eventBus.emitAndWait('task.deleted', payload)).resolves.toBeUndefined();
        expect(finished).toContain('after the failures');
    });

    it('leaves emit() as it was: it returns at once and the handlers still run', async () => {
        const finished: string[] = [];
        eventBus.on('task.deleted', async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            finished.push('done');
        });

        eventBus.emit('task.deleted', payload);

        expect(finished).toEqual([]);
        await vi.waitFor(() => expect(finished).toContain('done'));
    });
});
