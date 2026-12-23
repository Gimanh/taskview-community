import { type } from 'arktype';
import type { Request, Response } from 'express';
import { callWithCatch } from '../../utils/helpers';
import { StartDashboardTaskPicker } from './StartDashboardTaskPicker';
import { FetchCalendarTasksArkType, FetchDashboardArkType, FetchDashboardTasksArkType, SearchTaskArkType } from './start.types';

export class StartController {
    fetchAllLists = async (req: Request, res: Response) => {
        const organizationId = req.query.organizationId ? Number(req.query.organizationId) : undefined;
        const lists = await callWithCatch(() => req.appUser.startManager.fetchAllLists(organizationId));
        if (lists === null) return res.status(500).end();
        return res.tvJson(lists);
    };

    fetchAllState = async (req: Request, res: Response) => {
        if (!req?.query?.tz) {
            return res.status(400).send('tz is required');
        }
        const organizationId = req.query.organizationId ? Number(req.query.organizationId) : undefined;
        const state = await callWithCatch(() => req.appUser.startManager.fetchAllState(req.query.tz as string, organizationId));
        if (state === null) return res.status(500).end();
        return res.tvJson(state);
    };

    fetchCalendarTasks = async (req: Request, res: Response) => {
        const query = FetchCalendarTasksArkType(req.query);
        if (query instanceof type.errors) {
            return res.status(400).tvJson({ message: query.summary });
        }
        const tasks = await callWithCatch(() =>
            req.appUser.startManager.fetchCalendarTasks({
                from: query.from,
                to: query.to,
                organizationId: query.organizationId,
            })
        );
        if (tasks === null) return res.status(500).end();
        return res.tvJson(tasks);
    };

    fetchDashboard = async (req: Request, res: Response) => {
        const query = FetchDashboardArkType(req.query);
        if (query instanceof type.errors) {
            return res.status(400).tvJson({ message: query.summary });
        }
        const dashboard = await callWithCatch(() =>
            req.appUser.startManager.fetchDashboard({
                tz: query.tz,
                weekStart: query.weekStart,
                organizationId: query.organizationId,
            })
        );
        if (dashboard === null) return res.status(500).end();
        return res.tvJson(dashboard);
    };

    fetchDashboardTasks = async (req: Request, res: Response) => {
        const query = FetchDashboardTasksArkType(req.query);
        if (query instanceof type.errors) {
            return res.status(400).tvJson({ message: query.summary });
        }
        if (query.bucket !== 'overdue' && !query.date) {
            return res.status(400).tvJson({ message: 'date is required for this column' });
        }
        const list = await callWithCatch(() =>
            req.appUser.startManager.fetchDashboardTasks({
                tz: query.tz,
                bucket: query.bucket,
                date: query.date,
                offset: query.offset ?? 0,
                limit: Math.min(
                    query.limit ?? StartDashboardTaskPicker.DEFAULT_LIMIT,
                    StartDashboardTaskPicker.MAX_LIMIT
                ),
                organizationId: query.organizationId,
            })
        );
        if (list === null) return res.status(500).end();
        return res.tvJson(list);
    };

    searchTaskInAllProjects = async (req: Request, res: Response) => {
        const query = SearchTaskArkType(req.query);
        if (query instanceof type.errors) {
            return res.status(400).tvJson({ message: query.summary });
        }
        const found = await callWithCatch(() =>
            req.appUser.startManager.searchTaskInAllProjects({
                description: query.description,
                organizationId: query.organizationId,
                includeCompleted: query.includeCompleted === '1',
            })
        );
        if (found === null) return res.status(500).end();
        return res.tvJson(found);
    };
}
