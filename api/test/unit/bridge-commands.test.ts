import {HttpException} from '@nestjs/common';
import {describe, expect, it} from 'vitest';
import {BridgeCommands, COMMAND_BATCH, TBridgeCommand} from '../../src/endpoints/bridges/sockets/bridge-commands.service';

type Sent = {room: string; event: string; command: TBridgeCommand & {id: string}};

/** A stand-in for the `/bridges` namespace: the bridge in `room` answers each command with `answer`. */
function fakeServer(answer: (command: any) => unknown[] | 'timeout', connected = true) {
    const sent: Sent[] = [];
    const server = {
        to: (room: string) => ({
            timeout: () => ({
                emit: (event: string, command: any, ack: (err: Error | null, responses: unknown[]) => void) => {
                    sent.push({room, event, command});
                    const responses = answer(command);
                    if (responses === 'timeout') ack(new Error('operation has timed out'), []);
                    else ack(null, responses);
                },
            }),
        }),
        in: () => ({fetchSockets: async () => connected ? [{}] : [], disconnectSockets: () => undefined}),
    };
    return {server: server as any, sent};
}

const okAll = (command: any) => [{items: (command.moves ?? command.paths.map((p: string) => ({from: p}))).map((m: any) => ({path: m.from, ok: true}))}];

describe('BridgeCommands', () => {
    it('sends a command to the bridge\'s room with an id and answers its items', async () => {
        const commands = new BridgeCommands();
        const {server, sent} = fakeServer(okAll);
        commands.attach(server);

        const result = await commands.send('b1', {type: 'move', moves: [{from: '/Scans/a.pdf', to: '/Scans/b.pdf'}]});
        expect(result).toEqual([{path: '/Scans/a.pdf', ok: true}]);
        expect(sent).toHaveLength(1);
        expect(sent[0].room).toBe('bridge:b1');
        expect(sent[0].event).toBe('command');
        expect(sent[0].command).toMatchObject({type: 'move', moves: [{from: '/Scans/a.pdf', to: '/Scans/b.pdf'}]});
        expect(sent[0].command.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('sends batches of 200, prune with the last only', async () => {
        const commands = new BridgeCommands();
        const {server, sent} = fakeServer(okAll);
        commands.attach(server);

        const paths = Array.from({length: 450}, (_, i) => `/Scans/${i}.pdf`);
        const result = await commands.send('b1', {type: 'delete', paths, prune: '/Scans'});
        expect(result).toHaveLength(450);
        expect(sent.map(it => (it.command as any).paths.length)).toEqual([COMMAND_BATCH, COMMAND_BATCH, 50]);
        expect(sent.map(it => it.command.prune)).toEqual([undefined, undefined, '/Scans']);
        expect(new Set(sent.map(it => it.command.id)).size).toBe(3);
    });

    it('sends a prune alone', async () => {
        const commands = new BridgeCommands();
        const {server, sent} = fakeServer(() => [{items: []}]);
        commands.attach(server);
        await commands.send('b1', {type: 'delete', paths: [], prune: '/Scans/old'});
        expect(sent).toHaveLength(1);
        expect(sent[0].command.prune).toBe('/Scans/old');
    });

    it('refuses as offline when no socket is in the room (409)', async () => {
        const commands = new BridgeCommands();
        commands.attach(fakeServer(() => [], false).server);
        await expect(commands.send('b1', {type: 'delete', paths: ['/a']})).rejects.toMatchObject({status: 409, code: 'bridge.offline'});
    });

    it('times out when the bridge stays silent (504)', async () => {
        const commands = new BridgeCommands();
        commands.attach(fakeServer(() => 'timeout', true).server);
        const error = await commands.send('b1', {type: 'delete', paths: ['/a']}).catch(e => e);
        expect(error).toBeInstanceOf(HttpException);
        expect(error).toMatchObject({status: 504, code: 'bridge.timeout'});
    });
});
