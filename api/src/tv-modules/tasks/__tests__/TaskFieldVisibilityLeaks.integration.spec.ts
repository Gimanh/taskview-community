import axios from 'axios';
import { eq } from 'drizzle-orm';
import type http from 'http';
import { TasksSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { GoalPermissions, type GoalPermissionType } from '../../../types/auth.types';
import AuthModel from '../../auth/AuthModel';
import type {
    TaskFieldVisibilitySpecAuth,
    TaskFieldVisibilitySpecPlanningArgs,
    TaskFieldVisibilitySpecTask,
} from './TaskFieldVisibilityLeaks.integration.spec.types';

// cve-17: sprint planning and task history returned whole task rows, past the field rights of the role.
// A restricted member is played by an owner token narrowed to a set of permissions. Needs the vitest PostgreSQL.

const port = 1878;
const PASSWORD = 'user1!#Q';
const SECRET_NOTE = '<p>SECRET-NOTE-94</p>';
const SECRET_NOTE_V2 = '<p>SECRET-NOTE-v2</p>';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const bearer = (token: string): TaskFieldVisibilitySpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let owner: TaskFieldVisibilitySpecAuth;
let email = '';
let goalId = 0;
let sprintId = 0;
let backlogTaskId = 0;
let sprintTaskId = 0;
const tokenIds: number[] = [];

async function createSecretTask(description: string): Promise<number> {
    const response = await api.post('/module/tasks', { goalId, description, note: SECRET_NOTE, priorityId: 3 }, owner);
    expect(response.status).toBe(200);
    const id = response.data.response.id as number;
    await db().update(TasksSchema).set({ amount: '9000.00' }).where(eq(TasksSchema.id, id));
    return id;
}

async function tokenWith(permissions: GoalPermissionType[]): Promise<TaskFieldVisibilitySpecAuth> {
    const response = await api.post(
        '/module/api-tokens',
        {
            name: `field-visibility-${Date.now()}-${tokenIds.length}`,
            allowedPermissions: [GoalPermissions.GOAL_CAN_WATCH_CONTENT, ...permissions],
            allowedGoalIds: [goalId],
        },
        owner,
    );
    expect(response.status).toBe(200);
    tokenIds.push(response.data.response.item.id);
    return bearer(response.data.response.token);
}

const planning = (args: TaskFieldVisibilitySpecPlanningArgs) =>
    api.get(`/module/sprints/sprint/${sprintId}/planning?scope=${args.scope}`, args.auth);

const planningTask = (tasks: TaskFieldVisibilitySpecTask[], id: number) => tasks.find((task) => task.id === id);

const history = (auth: TaskFieldVisibilitySpecAuth) => api.get(`/module/tasks/${backlogTaskId}/history`, auth);

describe('task fields in sprint planning and task history (cve-17)', () => {
    beforeAll(async () => {
        server = new App(port).listen();

        email = `${Date.now()}field-visibility@mail.dest`;
        const registration = await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD });
        expect(registration.status).toBe(200);
        const user = await new AuthModel().getUserByLogin(email, true);
        if (!user) throw new Error(`registered user ${email} not found`);
        expect((await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`)).status).toBe(200);
        const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
        expect(login.status).toBe(200);
        owner = bearer(login.data.access);

        const goal = await api.post('/module/goals', { name: `field-visibility-${Date.now()}` }, owner);
        expect(goal.status).toBe(200);
        goalId = goal.data.response.id;

        const sprint = await api.post('/module/sprints', { goalId, name: 'Sprint 1', startDate: '2030-01-01', endDate: '2030-01-14' }, owner);
        expect(sprint.status).toBe(200);
        sprintId = sprint.data.response.id;

        backlogTaskId = await createSecretTask('backlog task');
        sprintTaskId = await createSecretTask('sprint task');
        await db().update(TasksSchema).set({ sprintId }).where(eq(TasksSchema.id, sprintTaskId));

        const noteChange = await api.patch('/module/tasks', { id: backlogTaskId, note: SECRET_NOTE_V2 }, owner);
        expect(noteChange.status).toBe(200);
    }, 60_000);

    afterAll(async () => {
        for (const id of tokenIds) await api.delete('/module/api-tokens', { ...owner, data: { id } });
        await api.delete('/module/goals', { ...owner, data: { goalId } });
        await db().delete(UsersSchema).where(eq(UsersSchema.email, email));
        server?.close();
    });

    describe('sprint planning', () => {
        it('refuses a member who may view sprints but not tasks', async () => {
            const auth = await tokenWith([GoalPermissions.SPRINT_CAN_VIEW]);

            expect((await api.get(`/module/tasks/${backlogTaskId}`, auth)).status).toBe(403);
            for (const scope of ['backlog', 'sprint'] as const) {
                const response = await planning({ auth, scope });
                expect(response.status).toBe(403);
                expect(JSON.stringify(response.data ?? '')).not.toContain('SECRET-NOTE');
            }
        });

        it('hides the note and the priority from a member without the rights to see them', async () => {
            const auth = await tokenWith([GoalPermissions.SPRINT_CAN_VIEW, GoalPermissions.COMPONENT_CAN_WATCH_CONTENT]);

            const backlog = await planning({ auth, scope: 'backlog' });
            expect(backlog.status).toBe(200);
            const fromBacklog = planningTask(backlog.data.response.tasks, backlogTaskId);
            expect(fromBacklog?.description).toBe('backlog task');
            expect(fromBacklog?.note).toBeNull();
            expect(fromBacklog?.priorityId).toBeNull();
            expect(fromBacklog?.amount).toBe('9000.00');

            const sprint = await planning({ auth, scope: 'sprint' });
            expect(sprint.status).toBe(200);
            const fromSprint = planningTask(sprint.data.response.tasks, sprintTaskId);
            expect(fromSprint?.note).toBeNull();
            expect(fromSprint?.priorityId).toBeNull();
            expect(JSON.stringify(sprint.data)).not.toContain('SECRET-NOTE');
        });

        it('shows the note and the priority to a member with those rights', async () => {
            const auth = await tokenWith([
                GoalPermissions.SPRINT_CAN_VIEW,
                GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
                GoalPermissions.TASK_CAN_WATCH_NOTE,
                GoalPermissions.TASKS_CAN_WATCH_PRIORITY,
            ]);

            const response = await planning({ auth, scope: 'backlog' });
            expect(response.status).toBe(200);
            const task = planningTask(response.data.response.tasks, backlogTaskId);
            expect(task?.note).toBe(SECRET_NOTE_V2);
            expect(task?.priorityId).toBe(3);
        });

        it('gives the owner every field', async () => {
            const response = await planning({ auth: owner, scope: 'sprint' });
            expect(response.status).toBe(200);
            const task = planningTask(response.data.response.tasks, sprintTaskId);
            expect(task?.note).toBe(SECRET_NOTE);
            expect(task?.priorityId).toBe(3);
            expect(task?.amount).toBe('9000.00');
        });
    });

    describe('task history', () => {
        it('hides current and earlier notes and priorities from a member without the rights to see them', async () => {
            const auth = await tokenWith([GoalPermissions.COMPONENT_CAN_WATCH_CONTENT, GoalPermissions.TASKS_CAN_ACCESS_HISTORY]);

            const current = await api.get(`/module/tasks/${backlogTaskId}`, auth);
            expect(current.status).toBe(200);
            expect(current.data.response.note).toBeNull();

            const response = await history(auth);
            expect(response.status).toBe(200);
            const entries = response.data.response.history as TaskFieldVisibilitySpecTask[];
            expect(entries.length).toBeGreaterThanOrEqual(2);
            for (const entry of entries) {
                expect(entry.note).toBeNull();
                expect(entry.priorityId).toBeNull();
                expect(entry.description).not.toBeNull();
            }
            expect(JSON.stringify(response.data)).not.toContain('SECRET-NOTE');
        });

        it('shows every version of the note to a member who may see notes', async () => {
            const auth = await tokenWith([
                GoalPermissions.COMPONENT_CAN_WATCH_CONTENT,
                GoalPermissions.TASKS_CAN_ACCESS_HISTORY,
                GoalPermissions.TASK_CAN_WATCH_NOTE,
            ]);

            const response = await history(auth);
            expect(response.status).toBe(200);
            const notes = (response.data.response.history as TaskFieldVisibilitySpecTask[]).map((entry) => entry.note);
            expect(notes).toContain(SECRET_NOTE);
            expect(notes).toContain(SECRET_NOTE_V2);
        });

        it('still refuses a member without the right to the history', async () => {
            const auth = await tokenWith([GoalPermissions.COMPONENT_CAN_WATCH_CONTENT, GoalPermissions.TASK_CAN_WATCH_NOTE]);
            expect((await history(auth)).status).toBe(403);
        });
    });
});
