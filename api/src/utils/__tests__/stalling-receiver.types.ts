import type { Server } from 'http';

export type StallingReceiver = {
    server: Server;
    url: (path: string) => string;
    /** connections the receiver still holds open */
    openConnections: () => number;
    /** requests that reached the receiver */
    requests: () => number;
    close: () => Promise<void>;
};
