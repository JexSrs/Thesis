import {HttpStatus, Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {Namespace} from 'socket.io';
import {ErrorCodes} from '../../../shared/enums/ErrorCodes.enum';
import {Exception} from '../../../shared/exceptions/exception';

/** Paths are the bridge's own, under its synced folders' names: `/Scans/2026/a.pdf`. */
export type TBridgeMove = {from: string; to: string; dir?: boolean};

export type TBridgeCommand =
    | {type: 'move'; moves: TBridgeMove[]; prune?: string}
    | {type: 'delete'; paths: string[]; prune?: string};

export const BridgeItemError = ['not_found', 'exists', 'invalid', 'failed'] as const;
export type TBridgeItemError = typeof BridgeItemError[number];

/** `path` is the item's source path (a move's `from`). */
export type TBridgeItemResult = {path: string; ok: boolean; error?: TBridgeItemError; message?: string};

export const COMMAND_BATCH = 200;
export const COMMAND_TIMEOUT = 60_000;

/** The part of a Socket.IO namespace the commands use, so tests can stand in for it. */
type TCommandServer = Pick<Namespace, 'to' | 'in'>;

/**
 * Sends `command` to a bridge's room (`bridge:<id>`) on `/bridges` and waits for its acknowledgement:
 * `{items: [{path, ok, error?}]}`. Long commands go in batches of 200, each waiting up to 60 seconds.
 */
@Injectable()
export class BridgeCommands {
    private server?: TCommandServer;
    timeout = COMMAND_TIMEOUT;

    static room(bridgeId: string) {
        return `bridge:${bridgeId}`;
    }

    attach(server: TCommandServer) {
        this.server = server;
    }

    /** Runs a command on the bridge's computer and answers what happened to each item; `prune` goes with the last batch. */
    async send(bridgeId: string, command: TBridgeCommand): Promise<TBridgeItemResult[]> {
        const results: TBridgeItemResult[] = [];
        const items = command.type === 'move' ? command.moves : command.paths;
        for (let i = 0; i < items.length || (i === 0 && command.prune); i += COMMAND_BATCH) {
            const prune = i + COMMAND_BATCH >= items.length ? command.prune : undefined;
            const part: TBridgeCommand = command.type === 'move'
                ? {type: 'move', moves: command.moves.slice(i, i + COMMAND_BATCH), prune}
                : {type: 'delete', paths: command.paths.slice(i, i + COMMAND_BATCH), prune};
            results.push(...await this.emit(bridgeId, part));
        }
        return results;
    }

    /** Drops the bridge's sockets: it was deleted, so they mustn't stay open. */
    async disconnect(bridgeId: string) {
        this.server?.in(BridgeCommands.room(bridgeId)).disconnectSockets(true);
    }

    /** Whether the bridge holds its command socket now. */
    async connected(bridgeId: string) {
        const sockets = await this.server?.in(BridgeCommands.room(bridgeId)).fetchSockets().catch(() => []) ?? [];
        return sockets.length > 0;
    }

    /** Refuses as offline unless the bridge holds its command socket now. */
    async assertConnected(bridgeId: string) {
        if (!await this.connected(bridgeId)) throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);
    }

    private async emit(bridgeId: string, command: TBridgeCommand) {
        if (!this.server) throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);

        const {timedOut, responses} = await new Promise<{timedOut: boolean; responses: unknown[]}>(resolve => {
            this.server!.to(BridgeCommands.room(bridgeId)).timeout(this.timeout).emit('command', {...command, id: randomUUID()}, (err: Error | null, responses: unknown[]) => {
                resolve({timedOut: !!err, responses: responses ?? []});
            });
        });

        const answer = responses.find((it): it is {items: TBridgeItemResult[]} => Array.isArray((it as {items?: unknown})?.items));
        if (answer) return answer.items;
        if (timedOut && responses.length === 0) {
            // No socket answered: none was there, or the one there stayed silent.
            if (!await this.connected(bridgeId)) throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);
            throw new Exception('the bridge did not answer in time', HttpStatus.GATEWAY_TIMEOUT, ErrorCodes.BRIDGE.TIMEOUT);
        }
        if (timedOut) throw new Exception('the bridge did not answer in time', HttpStatus.GATEWAY_TIMEOUT, ErrorCodes.BRIDGE.TIMEOUT);
        throw new Exception('the bridge is not connected', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.OFFLINE);
    }
}
