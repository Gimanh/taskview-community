import { createServer, type ServerResponse } from 'http';
import type { AddressInfo, Socket } from 'net';
import type { StallingReceiver } from './stalling-receiver.types';

/** Answers every request with the given status and the start of a body, and never finishes the body */
export async function startStallingReceiver(status: number): Promise<StallingReceiver> {
    const sockets = new Set<Socket>();
    const responses = new Set<ServerResponse>();
    let requests = 0;

    const server = createServer((req, res) => {
        requests++;
        req.resume();
        responses.add(res);
        res.writeHead(status, { 'Content-Type': 'text/plain' });
        res.write('a body that never ends');
    });
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    return {
        server,
        url: (path) => `http://127.0.0.1:${port}${path}`,
        openConnections: () => sockets.size,
        requests: () => requests,
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}
