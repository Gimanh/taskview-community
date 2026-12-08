import http from 'http';
import axios from 'axios';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../App';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1820;
const api = axios.create({
    baseURL: `http://localhost:${port}`,
    validateStatus: () => true,
    httpAgent: new http.Agent({ keepAlive: false }),
});
const credentials = { login: 'test@mail.dest', password: 'wrong-on-purpose' };

let server: http.Server;

/**
 * A browser origin that is not on the allow-list is a configuration problem of
 * the installation, not a server fault: it must be answered as a refusal that
 * names the setting, and never carry CORS headers.
 */
describe('CORS refusal', () => {
    beforeAll(() => {
        server = new App(port).listen();
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('refuses an origin that is not allowed with 403 and names the setting to change', async () => {
        const response = await api.post('/module/auth/login', credentials, { headers: { Origin: 'http://localhost:5174' } });

        expect(response.status).toBe(403);
        expect(response.data.message).toContain('http://localhost:5174');
        expect(response.data.message).toContain('CORS_ALLOWED_ORIGINS');
        expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('keeps the explanation in production, where server faults stay hidden', async () => {
        const saved = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const response = await api.post('/module/auth/login', credentials, { headers: { Origin: 'http://localhost:5174' } });
            expect(response.status).toBe(403);
            expect(response.data.message).toContain('CORS_ALLOWED_ORIGINS');
        } finally {
            process.env.NODE_ENV = saved;
        }
    });

    it('lets a request without an origin through to the route', async () => {
        const response = await api.post('/module/auth/login', credentials);
        expect(response.status).not.toBe(403);
        expect(response.status).toBeLessThan(500);
    });

    it('lets an allowed origin through with its CORS headers', async () => {
        const response = await api.post('/module/auth/login', credentials, { headers: { Origin: 'https://app.taskview.tech' } });
        expect(response.status).not.toBe(403);
        expect(response.headers['access-control-allow-origin']).toBe('https://app.taskview.tech');
    });
});
