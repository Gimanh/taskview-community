import { describe, expect, it } from 'vitest';
import { resolveStartMoment } from './utils';

const now = new Date('2026-12-03T10:00:00Z');

describe('resolveStartMoment', () => {
    it('returns the start moment when the task has a start time ahead', () => {
        const task = { startDate: '2026-12-03', startTime: '12:30:00', endDate: '2026-12-03', endTime: '14:00:00' };
        expect(resolveStartMoment({ task, now })?.toISOString()).toBe('2026-12-03T12:30:00.000Z');
    });

    it('needs no deadline to notify about the start', () => {
        const task = { startDate: '2026-12-04', startTime: '09:00:00', endDate: null, endTime: null };
        expect(resolveStartMoment({ task, now })?.toISOString()).toBe('2026-12-04T09:00:00.000Z');
    });

    it('skips a task that has a start date without a time', () => {
        const task = { startDate: '2026-12-04', startTime: null, endDate: '2026-12-05', endTime: '14:00:00' };
        expect(resolveStartMoment({ task, now })).toBeNull();
    });

    it('skips a start that has already passed', () => {
        const task = { startDate: '2026-12-03', startTime: '09:59:00', endDate: '2026-12-03', endTime: '14:00:00' };
        expect(resolveStartMoment({ task, now })).toBeNull();
    });

    it('skips a start that coincides with the deadline', () => {
        const task = { startDate: '2026-12-03', startTime: '14:00:00', endDate: '2026-12-03', endTime: '14:00' };
        expect(resolveStartMoment({ task, now })).toBeNull();
    });

    it('skips an unparseable start time', () => {
        const task = { startDate: '2026-12-03', startTime: 'soon', endDate: null, endTime: null };
        expect(resolveStartMoment({ task, now })).toBeNull();
    });
});
