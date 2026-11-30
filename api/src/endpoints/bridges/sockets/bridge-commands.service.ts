import {HttpStatus, Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {Namespace} from 'socket.io';
import {ErrorCodes} from '../../../shared/enums/ErrorCodes.enum.js';
import {Exception} from '../../../shared/exceptions/exception.js';

/** Paths are the bridge's own, relative to its data folder: `/Scans/2026/a.pdf`. */
export type TBridgeMove = {from: string; to: string; dir?: boolean};

export type TBridgeCommand =
    | {type: 'move'; moves: TBridgeMove[]; prune?: string}
    | {type: 'delete'; paths: string[]; prune?: string};

export const BridgeItemError = ['not_found', 'exists', 'invalid', 'failed'] as const;
export type TBridgeItemError = typeof BridgeItemError[number];

/** `path` is the item's source path (a move's `from`). */
export type TBridgeItemResult = {path: string; ok: boolean; error?: TBridgeItemError; message?: string};

const BATCH = 200;
const TIMEOUT = 60_000;

@Injectable()
export class BridgeCommands {
    private server?: Namespace;

    static room(bridgeId: string) {
        return `bridge:${bridgeId}`;
    }

    attach(server: Namespace) {
        this.server = server;
    }

    /** Runs a command on the bridge's computer and answers what happened to each item; `prune` goes with the last batch. */
    async send(bridgeId: string, command: TBridgeCommand): Promise<TBridgeItemResult[]> {
        const results: TBridgeItemResult[] = [];
        const items = command.type === 'move' ? command.moves : command.paths;
        for (let i = 0; i < items.length || (i === 0 && command.prune); i += BATCH) {
            const prune = i + BATCH >= items.length ? command.prune : undefined;
            const part: TBridgeCommand = command.type === 'move'
                ? {type: 'move', moves: command.moves.slice(i, i + BATCH), prune}
                : {type: 'delete', paths: command.paths.slice(i, i + BATCH), prune};
            results.push(...await this.emit(bridgeId, part));
        }
        return results;
    }

    /** Drops the bridge's sockets: it was deleted, so they mustn't stay open. */
    async disconnect(bridgeId: string) {
        await this.server?.in(BridgeCommands.room(bridgeId)).disconnectSockets(true);
    }

    /** Refuses as offline unless the bridge holds its command socket now. */
    async assertConnected(bridgeId: string) {
        const sockets = await this.server?.in(BridgeCommands.room(bridgeId)).fetchSockets().catch(() => []) ?? [];
        if (!sockets.length) throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);
    }

    private async emit(bridgeId: string, command: TBridgeCommand) {
        if (!this.server) throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);

        const {timedOut, responses} = await new Promise<{timedOut: boolean; responses: unknown[]}>(resolve => {
            this.server!.to(BridgeCommands.room(bridgeId)).timeout(TIMEOUT).emit('command', {...command, id: randomUUID()}, (err: Error | null, responses: unknown[]) => {
                resolve({timedOut: !!err, responses: responses ?? []});
            });
        });

        const answer = responses.find((it): it is {items: TBridgeItemResult[]} => Array.isArray((it as any)?.items));
        if (answer) return answer.items;
        if (timedOut) throw new Exception('the bridge did not answer in time', HttpStatus.GATEWAY_TIMEOUT, ErrorCodes.BRIDGE.TIMEOUT);
        throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);
    }
}
