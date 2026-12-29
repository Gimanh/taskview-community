import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import { appUserMiddleware } from './middlewares/app-user-middleware';
import { corsMiddleware } from './middlewares/cors';
import errorHandler from './middlewares/error-handler';
import { RateLimitMiddleware } from './middlewares/rate-limit';
import { RateLimitConfigReader } from './core/rate-limit/RateLimitConfig';
import routes from './routes';
import passport, { initPassportLogin } from './tv-modules/auth/strategies/passport-login';
import { LoginMethods } from './tv-modules/auth/LoginMethods';
import SessionStorage from './tv-modules/auth/SessionStorage';
import { AccountDeletion } from './tv-modules/auth/AccountDeletion';
import { InviteEmailDispatcher } from './tv-modules/collaboration/InviteEmailDispatcher';
import { PublicApiUrl } from './modules/public-url';
import { ProcessTimezone } from './modules/process-timezone';
import { validateWebhooksEnvOnStartup } from './tv-modules/webhooks/webhooks.utils';
import { validateSsoEnvOnStartup } from './tv-modules/sso/sso.utils';
import { validateImportEnvOnStartup } from './tv-modules/import/import.utils';
import { FileStorageFactory } from './tv-modules/files/storage/FileStorageFactory';
import { CommentsConfig } from './tv-modules/comments/CommentsConfig';
import cookieParser from 'cookie-parser';
import { registerAllEventHandlers, startAllWorkers } from './core/all-events';
import { ScimBodyErrorHandler } from './tv-modules/scim/middlewares/ScimBodyErrorHandler';
import { CalendarFeedRateLimitCaller } from './tv-modules/calendar-feed/middlewares/CalendarFeedRateLimitCaller';
import { CALENDAR_FEED_ICS_PATH } from './tv-modules/calendar-feed/types';

export default class App {
    public app: express.Application;
    public port: number;
    private readonly rateLimit: RateLimitMiddleware;

    constructor(port: number) {
        ProcessTimezone.enforceOnStartup();
        LoginMethods.validateOnStartup();
        SessionStorage.validateOnStartup();
        AccountDeletion.validateOnStartup();
        PublicApiUrl.validateOnStartup();
        InviteEmailDispatcher.validateOnStartup();
        validateWebhooksEnvOnStartup();
        validateSsoEnvOnStartup();
        validateImportEnvOnStartup();
        FileStorageFactory.validateOnStartup();
        CommentsConfig.validateOnStartup();
        RateLimitConfigReader.validateOnStartup();

        this.app = express();
        this.port = port;
        this.rateLimit = RateLimitMiddleware.fromEnv();

        this.guardEntrance();
        this.extendApp();

        this.initializeMiddlewares();
        registerAllEventHandlers();
        this.initializeRoutes();
        this.app.use(errorHandler);
        this.app.use(passport.initialize());
        initPassportLogin();

        this.extendMiddlewares();
    }

    protected extendApp(): void { }
    protected extendMiddlewares(): void { }

    private resolveTrustProxy(): boolean | number | string {
        const raw = process.env.TRUST_PROXY?.trim();
        if (!raw || raw.toLowerCase() === 'false') return false;
        if (raw.toLowerCase() === 'true') return true;
        if (/^\d+$/.test(raw)) return Number(raw);
        return raw;
    }

    private guardEntrance() {
        this.app.set('trust proxy', this.resolveTrustProxy());

        //add tvJson method, clien need response format like {response: data}
        this.app.use((_req: Request, res: Response, next) => {
            res.tvJson = function (data: any) {
                this.json({ response: data });
            };
            next();
        });

        this.app.use(helmet());
        this.app.use(corsMiddleware);
        // after CORS, so that a refusal reaches the browser with the headers it needs to read it
        this.app.use(this.rateLimit.byAddress);
    }

    private initializeMiddlewares() {
        this.app.use(cookieParser());
        // Provider webhooks carry a whole issue plus a comment; mounted first, so this parser keeps their raw body
        // for the signature check (inside a mounted path req.url no longer contains /webhook/)
        this.app.use('/module/integrations/webhook', express.json({
            limit: '1mb',
            verify: (req: any, _res, buf) => {
                req.rawBody = buf;
            },
        }));
        this.app.use(express.json({
            // RFC 7644 §3.1: SCIM clients (Entra ID, Okta, OneLogin) send application/scim+json
            type: ['application/json', 'application/scim+json'],
            verify: (req: any, _res, buf) => {
                // Store raw body for webhook signature verification github and gitlab integrations
                if (req.url?.includes('/webhook/')) {
                    req.rawBody = buf;
                }
            },
        }));
        this.app.use(express.urlencoded({
            extended: true,
            verify: (req: any, _res, buf) => {
                // Slack sends slash commands / interactivity as urlencoded; keep the raw body
                // for HMAC signature verification (VerifySlackRequest).
                if (req.url?.includes('/messaging/slack/')) {
                    req.rawBody = buf;
                }
            },
        }));
        this.app.use(appUserMiddleware);
        if (this.rateLimit.enabled) {
            this.app.use(CALENDAR_FEED_ICS_PATH, CalendarFeedRateLimitCaller.handler);
        }
        this.app.use(this.rateLimit.byCaller);
    }

    private initializeRoutes() {
        for (const i in routes) {
            this.app.use(i, new routes[i]().getRouter());
        }
        this.app.use('/scim/v2', ScimBodyErrorHandler);
    }

    public listen() {
        return this.app.listen(this.port, '0.0.0.0', async () => {
            console.log(`Server is running on port ${this.port}`);
            await startAllWorkers();
        });
    }
}
