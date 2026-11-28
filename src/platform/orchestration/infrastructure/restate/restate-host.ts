import { Inject, Injectable, Logger } from '@nestjs/common';
import { createEndpointHandler } from '@restatedev/restate-sdk';
import {
  createServer,
  type Http2Server,
  type ServerHttp2Session,
} from 'node:http2';
import type { Socket } from 'node:net';

import { RestateRegistry } from '../../application/restate-registry';
import { RESTATE_CONFIG, type RestateConfig } from './restate.config';

/**
 * Hosts registered Restate definitions over HTTP/2.
 *
 * Execution durability is managed by Restate Server.
 * This host manages only the local transport lifecycle.
 */
@Injectable()
export class RestateHost {
  private readonly logger = new Logger(RestateHost.name);

  private readonly sessions = new Set<ServerHttp2Session>();

  private readonly sockets = new Set<Socket>();

  private server?: Http2Server;

  constructor(
    @Inject(RESTATE_CONFIG)
    private readonly config: RestateConfig,
    private readonly registry: RestateRegistry,
  ) {}

  /**
   * Starts the HTTP/2 listener after registry composition.
   */
  async start(): Promise<void> {
    if (!this.config.hostEnabled) {
      this.logger.log('Restate host is disabled');
      return;
    }

    if (this.server) {
      throw new Error('Restate host is already started');
    }

    const definitions = this.registry.getDefinitions();

    if (definitions.length === 0) {
      throw new Error('No Restate definitions registered');
    }

    this.validateSecurity();

    this.registry.seal();

    const handler = createEndpointHandler({
      services: [...definitions],
      identityKeys: [...this.config.identityKeys],
    });

    const server = createServer(handler);

    this.trackConnections(server);

    this.server = server;

    try {
      await this.listen(server);
    } catch (error) {
      for (const socket of this.sockets) {
        socket.destroy();
      }

      this.server = undefined;
      throw error;
    }

    this.logger.log(
      `Restate host listening on ` +
        `${this.config.hostAddress}:${this.config.hostPort} ` +
        `(${definitions.length} definitions)`,
    );
  }

  /**
   * Stops accepting requests and drains active connections
   * within the configured shutdown deadline.
   */
  async shutdown(): Promise<void> {
    const server = this.server;

    if (!server) return;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.logger.warn(
          'Restate shutdown deadline exceeded; closing connections',
        );

        for (const session of this.sessions) {
          session.destroy();
        }

        for (const socket of this.sockets) {
          socket.destroy();
        }
      }, this.config.shutdownTimeoutMs);

      server.close((error) => {
        clearTimeout(timer);

        if (error) {
          reject(error);
          return;
        }

        resolve();
      });

      for (const session of this.sessions) {
        session.close();
      }
    });

    this.server = undefined;

    this.logger.log('Restate host stopped');
  }

  /**
   * Indicates whether the local listener is active.
   *
   * Does not represent Restate cluster availability
   * or deployment registration status.
   */
  isListening(): boolean {
    return this.server?.listening ?? false;
  }

  /**
   * Prevents accidental startup without request verification.
   */
  private validateSecurity(): void {
    if (this.config.identityKeys.length > 0) {
      return;
    }

    if (!this.config.allowUnsignedRequests) {
      throw new Error('Restate request identity verification is required');
    }

    this.logger.warn('Restate host accepts unsigned requests');
  }

  /**
   * Tracks transport resources for graceful shutdown.
   */
  private trackConnections(server: Http2Server): void {
    server.on('connection', (socket: Socket) => {
      this.sockets.add(socket);

      socket.once('close', () => {
        this.sockets.delete(socket);
      });
    });

    server.on('session', (session) => {
      this.sessions.add(session);

      session.once('close', () => {
        this.sessions.delete(session);
      });
    });
  }

  /**
   * Resolves only after the listener has successfully bound.
   */
  private listen(server: Http2Server): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening);
        reject(error);
      };

      const onListening = (): void => {
        server.off('error', onError);

        server.on('error', (error: Error) => {
          this.logger.error('Restate HTTP/2 server error', error.stack);
        });

        resolve();
      };

      server.once('error', onError);
      server.once('listening', onListening);

      server.listen(this.config.hostPort, this.config.hostAddress);
    });
  }
}
