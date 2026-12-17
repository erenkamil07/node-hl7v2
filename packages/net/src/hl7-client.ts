import net from 'node:net';
import tls from 'node:tls';
import type {
  HL7Batch,
  HL7BatchFile,
  HL7Message,
  HL7ValidateOptions,
} from 'hl7v2';
import { MSHSegment } from 'hl7v2';
import { AsyncEventEmitter } from 'node-events-async';
import reconnectCore from 'reconnect-core';
import type { StrictOmit } from 'ts-gems';
import { uid } from 'uid';
import {
  acceptMessage,
  ackModeOf,
  type HL7AcceptAcknowledgment,
} from './helpers/acknowledgment.js';
import {
  type HL7BatchAcknowledgment,
  HL7BatchReplies,
  replyBatchFile,
} from './helpers/batch.js';
import {
  type HL7ConnectionFactory,
  HL7PendingConnection,
  type HL7ProxyOptions,
  openThrough,
  socksConnection,
} from './helpers/connection.js';
import { isRoutable } from './helpers/is-routable.js';
import { HL7Request } from './hl7-request.js';
import { HL7Response } from './hl7-response.js';
import { HL7Router } from './hl7-router.js';
import { HL7Socket } from './hl7-socket.js';
import type {
  HL7ErrorMiddleware,
  HL7MessageFilter,
  HL7Middleware,
  HL7ResponseHook,
} from './types.js';

/**
 * An MLLP client over TCP or TLS. It connects to a server, re-establishes a
 * lost connection (using `reconnect-core`), and sends messages and batches.
 * Like the server, it passes the messages the server sends to it to handlers
 * added with `use()`, and acknowledges them.
 *
 * The constructor is protected: create a client with `createClient()` or
 * `createTlsClient()`.
 *
 * @example
 * ```ts
 * const client = Hl7Client.createClient({
 *   host: 'localhost',
 *   port: 2575,
 *   responseTimeout: 10000,
 * });
 * await client.connect();
 * const ack = await client.sendMessageWaitAck(msg);
 * console.log(ack.get('MSA-1')); // AA
 * await client.close();
 * ```
 */
export class Hl7Client extends AsyncEventEmitter<Hl7Client.Events> {
  /** The reconnect logic. */
  protected _connectionManager: Hl7Client.ConnectionManager;
  /** The router the `use()`, `onError()` and `beforeResponse()` calls go to. */
  protected _router = new HL7Router();
  /** The current connection; `undefined` without one. */
  protected _socket?: HL7Socket;
  /** The `connect()` in progress, shared by the calls made meanwhile. */
  protected _connecting?: Promise<void>;
  /** Rejects the connection in progress; set while connecting. */
  protected _abortConnect?: (error: Error) => void;
  /** Whether the client connects over TLS. */
  protected _tls?: boolean;
  /** The options given at creation; the setters change them. */
  protected _options: Hl7Client.NetConnectOptions | Hl7Client.TlsConnectOptions;

  /**
   * Creates a client for plain TCP. It does not connect: call `connect()`,
   * or send.
   *
   * @param options - The options of `net.connect()` (`host`, `port` and so
   * on) plus the client's own.
   * @returns The client.
   * @throws TypeError when both `proxy` and `createConnection` are given.
   *
   * @example
   * ```ts
   * const client = Hl7Client.createClient({ host: 'localhost', port: 2575 });
   * ```
   */
  static createClient(options: Hl7Client.NetConnectOptions): Hl7Client {
    const client = new Hl7Client(options);
    client._tls = false;
    return client;
  }

  /**
   * Creates a client for TLS. It does not connect: call `connect()`, or
   * send.
   *
   * @param options - The options of `tls.connect()` (`host`, `port`, `ca`,
   * `servername`, `rejectUnauthorized` and so on) plus the client's own.
   * @returns The client.
   * @throws TypeError when both `proxy` and `createConnection` are given.
   *
   * @example
   * ```ts
   * const client = Hl7Client.createTlsClient({
   *   host: 'hl7.example.org',
   *   port: 2576,
   *   ca: readFileSync('ca.pem'),
   * });
   * ```
   */
  static createTlsClient(options: Hl7Client.TlsConnectOptions): Hl7Client {
    const client = new Hl7Client(options);
    client._tls = true;
    return client;
  }

  /**
   * Sets the reconnect logic up. Use `createClient()` or
   * `createTlsClient()`.
   *
   * @param options - The client's options.
   * @throws TypeError when both `proxy` and `createConnection` are given.
   */
  protected constructor(
    options: Hl7Client.NetConnectOptions | Hl7Client.TlsConnectOptions,
  ) {
    super();
    if (options.proxy && options.createConnection) {
      throw new TypeError('Give either proxy or createConnection, not both');
    }
    this._options = options;
    let reconnecting = false;
    const connectionManager = socketReconnect({
      ...this._options.reconnect,
      timeout: this._options.connectTimeout,
    } as any)
      .on('error', err => {
        if (!connectionManager.reconnect) return;
        this.emit('error', err);
      })
      .on('connect', (connection: net.Socket | HL7PendingConnection) => {
        /* Through a proxy or a factory: the socket, connected and ready already */
        const pending = connection instanceof HL7PendingConnection;
        const tcpSocket = pending ? connection.socket! : connection;
        if (!this._socket) {
          const socket = (this._socket = new HL7Socket(
            tcpSocket,
            this._options,
          ));
          socket.on('connect', () => this.emit('connect'));
          socket.on('ready', () => this.emit('ready'));
          socket.on('lookup', (err, address, family, host) =>
            this.emit('lookup', err, address, family, host),
          );
          socket.on('close', () => {
            this._socket = undefined;
            this.emit('close');
          });
          socket.on('error', err => this.emit('error', err));
          socket.on('warning', warning => this.emit('warning', warning));
          /*
           * Answered over the socket the message came on: the reconnect logic
           * may have dropped `_socket` meanwhile (it reports a connection lost
           * on 'end' or 'error', before it closes)
           */
          socket.on('message', message => {
            this.emit('message', message);
            this._onMessage(message, socket);
          });
          socket.on('batch', file => {
            this.emit('batch', file);
            this._onBatch(file, socket);
          });
          socket.on('send', message => this.emit('send', message));
          socket.on('sendBatch', file => this.emit('sendBatch', file));
          socket.on('data', data => this.emit('data', data));
          socket.on('write', data => this.emit('write', data));
        } else this._socket._bindSocket(tcpSocket);
        if (reconnecting) this.emit('reconnect', tcpSocket);
        reconnecting = false;
        this.emit('connect');
        if (pending) this.emit('ready');
      })
      .on('reconnect', (n, delay) => {
        if (n === 0 && delay === 0) return;
        reconnecting = true;
        this.emit('reconnecting', n, delay);
      })
      .on('disconnect', err => {
        this._socket = undefined;
        if (connectionManager.reconnect) {
          if (err) err.message = `TCP socket connection lost: ${err.message}`;
          else err = new Error('TCP socket connection lost');
          this.emit('disconnect', err);
        } else this.emit('disconnect');
      });
    /* Typed by an interface of our own: reconnect-core's types are not a dependency */
    this._connectionManager =
      connectionManager as unknown as Hl7Client.ConnectionManager;
  }

  /** Whether a connection is open. */
  get connected(): boolean {
    return this._socket?.connected ?? false;
  }

  /** Whether there is no open connection; `true` before `connect()`. */
  get closed(): boolean {
    return this._socket?.closed ?? true;
  }

  /**
   * The `readyState` of the TCP socket (`'opening'`, `'open'`, `'readOnly'`,
   * `'writeOnly'`), or `'closed'` when there is no connection.
   */
  get readyState() {
    return this._socket?.readyState || 'closed';
  }

  /** `host:port` from the options. */
  get uri(): string {
    return this._options.host + ':' + this._options.port;
  }

  /** The local address of the current connection; `undefined` without one. */
  get localAddress() {
    return this._socket?.localAddress;
  }

  /** The local port of the current connection; `undefined` without one. */
  get localPort() {
    return this._socket?.localPort;
  }

  /** The local address family of the current connection; `undefined` without one. */
  get localFamily() {
    return this._socket?.localFamily;
  }

  /**
   * The remote address of the current connection (an IPv4-mapped IPv6
   * address without its `::ffff:` prefix), or the `host` option without one.
   */
  get remoteAddress() {
    return this._socket?.remoteAddress || this._options.host;
  }

  /** The remote port of the current connection, or the `port` option without one. */
  get remotePort() {
    return this._socket?.remotePort || this._options.port;
  }

  /** The remote address family of the current connection. */
  get remoteFamily() {
    return this._socket?.remoteFamily;
  }

  /** The `connectTimeout` option. See `setConnectTimeout()`. */
  get connectTimeout(): number | undefined {
    return this._options.connectTimeout;
  }

  /** The `responseTimeout` option. See `setResponseTimeout()`. */
  get responseTimeout(): number | undefined {
    return this._options.responseTimeout;
  }

  /** The `maxBufferSize` option, `0` when not set. See `setMaxBufferSize()`. */
  get maxBufferSize(): number {
    return this._options.maxBufferSize || 0;
  }

  /**
   * The local address of the current connection.
   *
   * @returns As `HL7Socket.address()`, or `undefined` without a connection.
   */
  address() {
    return this._socket?.address();
  }

  /**
   * Connects. Resolves at once when already connected. Calls made while
   * connecting wait for the same connection.
   *
   * Reconnection is turned on by `connect()`: when the connection fails or is
   * lost, the client tries again, waiting as `reconnect` sets, until
   * `close()` (or until `reconnect.failAfter` attempts). This holds after a
   * rejected `connect()` too: call `close()` to stop retrying.
   *
   * @returns Resolves on the `ready` event: for TCP once connected, for TLS
   * once the handshake is done and the server certificate accepted. Rejects
   * with the first `error` event (a refused connection, a refused
   * certificate, a connect timeout), or with `Client closed while connecting`
   * when `close()` is called first.
   *
   * @example
   * ```ts
   * try {
   *   await client.connect();
   * } catch (e) {
   *   await client.close(); // stop the reconnection attempts
   *   throw e;
   * }
   * ```
   */
  async connect(): Promise<void> {
    if (this.connected) return;
    /*
     * Calls made while connecting wait for the same connection; each opening
     * its own left the earlier ones unread and their waits unanswered
     */
    if (!this._connecting) {
      this._connecting = this._connect().finally(() => {
        this._connecting = undefined;
      });
    }
    return this._connecting;
  }

  /**
   * Starts a connection through the reconnect logic.
   *
   * @returns Resolves on `ready`, rejects on the first `error` or when
   * `close()` interrupts it.
   */
  protected _connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        this.removeListener('ready', onReady);
        this.removeListener('error', onError);
        this._abortConnect = undefined;
      };
      const onReady = () => {
        done();
        resolve();
      };
      const onError = (error: any) => {
        done();
        reject(error);
      };
      this._abortConnect = onError;
      this.once('ready', onReady);
      this.once('error', onError);
      this._connectionManager.reconnect = true;
      this._connectionManager.connect({
        tls: this._tls,
        options: this._options,
      });
    });
  }

  /**
   * Turns reconnection off and closes the connection. A connection still
   * being opened is dropped, and `connect()` waiting for it rejects.
   *
   * @param waitRunningHandlers - Milliseconds to wait first for the
   * `sendMessageWaitAck()` and `sendBatchWaitAck()` calls in progress (see
   * `HL7Socket.close()`). Without it, it does not wait.
   */
  async close(waitRunningHandlers?: number): Promise<void> {
    this._connectionManager.reconnect = false;
    this._abortConnect?.(new Error('Client closed while connecting'));
    await this._socket?.close(waitRunningHandlers);
    this._connectionManager.disconnect();
    /*
     * reconnect-core's disconnect() only calls end(), which leaves a socket
     * that is still connecting open until the connect timeout destroys it
     */
    const manager = this._connectionManager as unknown as {
      connected: boolean;
      _connection?: net.Socket | HL7PendingConnection;
    };
    if (manager._connection && !manager.connected)
      manager._connection.destroy();
    this._connectionManager.reset();
  }

  /**
   * Sends a message without waiting for an answer, connecting first when not
   * connected. An empty MSH-18 is set to `UNICODE UTF-8` before sending, in
   * versions whose MSH has field 18 (2.3 and later); the message object is
   * changed. A message is encoded in its MSH-18 character set. See
   * `HL7Socket.sendMessage()`.
   *
   * @param message - The message to send.
   * @returns Rejects when the connection cannot be made or the socket is not
   * writable.
   */
  async sendMessage(message: HL7Message): Promise<void> {
    if (!this.connected) await this.connect();
    this._socket!.sendMessage(message);
  }

  /**
   * Sends a message, connecting first when not connected, and resolves with
   * its response: the first received message whose MSA-2 is the sent
   * message's control ID (MSH-10), whatever its type: an `ACK`, or an
   * application response such as `ADR^A19` for a `QRY^A19`. A response is not
   * passed to the client's handlers and is not acknowledged.
   *
   * In enhanced acknowledgment mode, `options.acknowledgment` chooses which
   * acknowledgment resolves (see {@link HL7Socket.WaitAckOptions}).
   *
   * @param request - The message to send.
   * @param options - Which acknowledgment to wait for.
   * @returns The response.
   * @throws Error `"Response timeout"` after `responseTimeout` milliseconds,
   * when it is set (without it, it waits indefinitely);
   * `"Socket closed before response"`, or the socket's error, when the
   * connection closes or fails first; at once when MSH-15 and MSH-16 are both
   * `NE`, since no acknowledgment will come. The promise rejects with it.
   *
   * @example
   * ```ts
   * msg.header.field(MSHSegment.AcceptAcknowledgmentType).setValue('AL');
   * msg.header.field(MSHSegment.ApplicationAcknowledgmentType).setValue('AL');
   * const ack = await client.sendMessageWaitAck(msg, {
   *   acknowledgment: 'application',
   * });
   * console.log(ack.get('MSA-1')); // AA, not the CA that came first
   * ```
   */
  async sendMessageWaitAck(
    request: HL7Message,
    options?: HL7Socket.WaitAckOptions,
  ): Promise<HL7Message> {
    if (!this.connected) await this.connect();
    return this._socket!.sendMessageWaitAck(request, options);
  }

  /**
   * Sends a batch file (FHS to FTS) or a batch (BHS to BTS) in one MLLP
   * block, connecting first when not connected, without waiting for the
   * reply. A file or batch header without a control ID (FHS-11, BHS-11) is
   * given one. See `HL7Socket.sendBatch()`.
   *
   * @param batch - The batch file or batch to send.
   * @returns The file sent: the given `HL7BatchFile`, or an `HL7BatchFile`
   * with no file header holding the given `HL7Batch`.
   */
  async sendBatch(batch: HL7BatchFile | HL7Batch): Promise<HL7BatchFile> {
    if (!this.connected) await this.connect();
    return this._socket!.sendBatch(batch);
  }

  /**
   * Sends a batch file or batch as `sendBatch()` does, and resolves with the
   * reply batch: the first received batch whose FHS-12 is the sent FHS-11,
   * or, when the sent file has no file header, whose first BHS-12 is the sent
   * first BHS-11. The reply is not reported as a `batch` event.
   *
   * @param batch - The batch file or batch to send.
   * @returns The reply batch file.
   * @throws Error on `responseTimeout`, on a connection error or on close, as
   * `sendMessageWaitAck()` does. The promise rejects with it.
   *
   * @example
   * ```ts
   * const batch = HL7Batch.create();
   * batch.messages.push(msg1, msg2, msg3);
   * const reply = await client.sendBatchWaitAck(batch);
   * for (const ack of reply.messages) console.log(ack.get('MSA-2'), ack.get('MSA-1'));
   * ```
   */
  async sendBatchWaitAck(
    batch: HL7BatchFile | HL7Batch,
  ): Promise<HL7BatchFile> {
    if (!this.connected) await this.connect();
    return this._socket!.sendBatchWaitAck(batch);
  }

  /**
   * Sets `connectTimeout` for the next connection attempts.
   *
   * @param value - Milliseconds, or `null` to remove it.
   */
  setConnectTimeout(value: number | null) {
    this._options.connectTimeout = value ?? undefined;
  }

  /**
   * Sets `responseTimeout`, for the current connection too.
   *
   * @param value - Milliseconds, or `null` to remove it.
   */
  setResponseTimeout(value: number | null) {
    this._options.responseTimeout = value ?? undefined;
    if (this._socket) this._socket.responseTimeout = value ?? undefined;
  }

  /**
   * Sets `maxBufferSize`, for the current connection too.
   *
   * @param value - The size in bytes.
   */
  setMaxBufferSize(value: number) {
    this._options.maxBufferSize = value;
    if (this._socket) this._socket.setMaxBufferSize(value);
  }

  /**
   * Sets TCP keep-alive (`keepAlive`, `keepAliveInitialDelay`), for the
   * current connection too.
   *
   * @param enable - Whether to turn keep-alive on.
   * @param initialDelay - The delay, in milliseconds, before the first probe.
   */
  setKeepAlive(enable?: boolean, initialDelay?: number) {
    this._options.keepAlive = enable;
    this._options.keepAliveInitialDelay = initialDelay;
    this._socket?.setKeepAlive(enable, initialDelay);
  }

  /**
   * Adds a handler for the messages the server sends to the client, as
   * `HL7Server.use()` does. They are processed and acknowledged as on the
   * server (a message without a control ID in MSH-10 is given one first),
   * with these differences: the client has no handler timeout (a handler
   * that never calls `next()` leaves its message unanswered), and its
   * acknowledgments keep MSH-3 and MSH-4 from the received MSH-5 and MSH-6
   * (there is no `applicationName` or `facilityName` option).
   *
   * @param handler - The handler, or a router.
   * @param priority - The order the handler runs in. Default `0`.
   *
   * @example
   * ```ts
   * client.use('ADT^A08', req => updatePatient(req.message));
   * ```
   */
  use(handler: HL7Router | HL7Middleware, priority?: number): void;
  /**
   * Adds a handler, or a router's handlers, for the messages `filter`
   * matches. See the form without a filter for the order handlers run in.
   *
   * @param filter - Which messages the handler takes. See
   * {@link HL7MessageFilter}.
   * @param handler - The handler, or a router.
   * @param priority - The order the handler runs in. Default `0`.
   */
  use(
    filter: HL7MessageFilter,
    handler: HL7Router | HL7Middleware,
    priority?: number,
  ): void;
  use(...args: any[]): void {
    (this._router.use as any)(...args);
  }

  /**
   * Processes a received message.
   *
   * @param message - The received message.
   * @param socket - The connection it came on.
   */
  protected _onMessage(message: HL7Message, socket: HL7Socket) {
    this._process(message, socket).catch(() => undefined);
  }

  /**
   * Answers a received batch with a batch, as `HL7Server` does.
   *
   * @param file - The received batch file.
   * @param socket - The connection it came on.
   */
  protected _onBatch(file: HL7BatchFile, socket: HL7Socket) {
    (async () => {
      const replies: HL7Message[][] = [];
      for (const batch of file.batches) {
        const gathered = new HL7BatchReplies();
        for (const message of batch.messages) {
          await this._process(message, socket, gathered);
        }
        replies.push(gathered.messages);
      }
      const policy = this._options.batchAcknowledgment ?? 'all';
      if (policy === 'none' || !socket.writable) return;
      socket.sendBatch(replyBatchFile(file, replies, policy));
    })().catch(e => {
      this.emit('error', e);
    });
  }

  /**
   * Adds an error handler, or a router's error handlers, as
   * `HL7Server.onError()` does. Error handlers see the error but do not clear
   * it: the request is answered with a NAK for it (unless it was answered
   * already) and the client emits `error`.
   *
   * @param handler - The error handler, or a router.
   * @param priority - The order the handler runs in. Default `0`.
   *
   * @example
   * ```ts
   * client.onError((error, req) => {
   *   console.error(`${req.message.controlId} failed:`, error.message);
   * });
   * ```
   */
  onError(handler: HL7Router | HL7ErrorMiddleware, priority = 0) {
    this._router.onError(handler, priority);
  }

  /**
   * Adds a hook called with every answer the client sends to a request the
   * other side made, as `HL7Server.beforeResponse()` does.
   *
   * @param hook - The hook.
   */
  beforeResponse(hook: HL7ResponseHook) {
    this._router.beforeResponse(hook);
  }

  /**
   * Processes one message: accepts it, routes it and answers it.
   *
   * @param message - The received message.
   * @param socket - The connection it came on.
   * @param batch - The replies of the batch it came in, when it came in one.
   * @returns Resolves once the message is answered.
   */
  protected _process(
    message: HL7Message,
    socket: HL7Socket,
    batch?: HL7BatchReplies,
  ): Promise<void> {
    // A response to our own request, or any acknowledgment, is not answered
    if (!isRoutable(message, socket)) return Promise.resolve();
    const when = this._options.acceptAcknowledgment ?? 'receipt';
    /* Every answer goes through the request: the hooks, then out */
    const req = new HL7Request(socket, message, batch, {
      acceptPending: when === 'processed' && !!ackModeOf(message).accept,
      beforeResponse: this._router.responseHooks,
      onError: e => this.emit('error', e),
    });
    const accepted = acceptMessage(
      message,
      (ack, error) => req.send(ack, error ? 'reject' : 'accept', error),
      this._options.validate,
      when,
    );
    if (!accepted) return req.flushed();
    /* Answered by its control ID: one it lacks is given, as the server does */
    if (!message.header.field(MSHSegment.MessageControlID).getValue())
      message.header.field(MSHSegment.MessageControlID).setValue(uid(8));
    const res = new HL7Response(req);
    return new Promise<void>(resolve => {
      this._router.handle(req, res, () => {
        if (res.error) this.emit('error', res.error);
        req.flushed().then(resolve);
      });
    });
  }
}

export namespace Hl7Client {
  /**
   * The events of an `Hl7Client`, with their arguments. It has the events of
   * {@link HL7Socket.Events}, forwarded from the current connection, and
   * these. `connect` fires once per connection, reconnections included (for
   * TLS, before the handshake), and `ready` once the connection can be used.
   * Errors of connection attempts are not emitted after `close()`. A
   * `batch` event is a batch that is not the reply awaited by
   * `sendBatchWaitAck()`.
   *
   * @example
   * ```ts
   * client.on('reconnecting', (attempt, delay) =>
   *   console.log(`Reconnecting (${attempt}) in ${delay} ms`),
   * );
   * ```
   */
  export interface Events extends HL7Socket.Events {
    /**
     * A reconnection attempt is about to be made: the attempt number and the
     * delay waited, in milliseconds.
     */
    reconnecting: [n: number, delay: number];
    /** A reconnection attempt succeeded. */
    reconnect: [socket: net.Socket];
    /**
     * The connection failed or was lost. While reconnection is on, it carries
     * an error (`"TCP socket connection lost[: reason]"`); after `close()`,
     * none.
     */
    disconnect: [error?: Error];
  }

  /* The options both kinds of client take (see NetConnectOptions) */
  interface CommonConnectOptions {
    /**
     * Milliseconds a connection attempt may take; then it fails with
     * `"Connection timed out after <n> ms"`. The `timeout` option of
     * `net.connect()` is not passed on. Default: none.
     */
    connectTimeout?: number;
    /**
     * The largest frame, in bytes, the client accepts. A larger frame is
     * dropped, not parsed or routed, and the connection is closed with an
     * `error` ("Max buffer size exceeded"); it is then re-established.
     * Default: no limit.
     */
    maxBufferSize?: number;
    /**
     * Milliseconds `sendMessageWaitAck()` and `sendBatchWaitAck()` wait for
     * an answer. Without it they wait indefinitely.
     */
    responseTimeout?: number;
    /** Turn TCP keep-alive on for every connection. Default `false`. */
    keepAlive?: boolean;
    /** The keep-alive initial delay, in milliseconds. */
    keepAliveInitialDelay?: number;
    /** Parse received messages and batches in strict mode. Default `false`. */
    parseStrict?: boolean;
    /**
     * The character set for a received message with an empty or unknown
     * MSH-18, and for encoding a message whose MSH-18 is unknown. See
     * `HL7Socket.Options.defaultCharset`.
     */
    defaultCharset?: string;
    /**
     * Validate received messages against their version's dictionary
     * (`HL7Message.validate()`): one with errors of severity `E` is answered
     * with a NAK listing them and is not passed to the handlers. Default
     * `false`.
     */
    validate?: boolean | HL7ValidateOptions;
    /**
     * When the accept acknowledgment is sent. Default `'receipt'`. See
     * `HL7Server.Options.acceptAcknowledgment`.
     */
    acceptAcknowledgment?: HL7AcceptAcknowledgment;
    /**
     * What the reply to a received batch carries. Default `'all'`. See
     * {@link HL7BatchAcknowledgment}.
     */
    batchAcknowledgment?: HL7BatchAcknowledgment;
    /** How a failed or lost connection is retried. */
    reconnect?: ReconnectOptions;
    /**
     * Connect through a SOCKS proxy (v4 or v5). Every connection goes
     * through it, reconnects included; a TLS client starts TLS over the
     * tunnel, with the server's name for SNI and the certificate check.
     */
    proxy?: HL7ProxyOptions;
    /**
     * Opens each connection itself: resolves with a connected socket to
     * `host`:`port`, over which a TLS client starts TLS. For a transport the
     * client does not know; `proxy` is one built in. Not together with
     * `proxy`, which throws a `TypeError`.
     */
    createConnection?: HL7ConnectionFactory;
  }

  /**
   * The options of `createClient()`: those of `net.connect()` (without
   * `onread`, `readable`, `writable`) plus the client's own.
   */
  export type NetConnectOptions = StrictOmit<
    net.TcpNetConnectOpts,
    'onread' | 'readable' | 'writable'
  > &
    CommonConnectOptions;

  /**
   * The options of `createTlsClient()`: those of `tls.connect()` (without
   * `socket`) plus the client's own.
   */
  export type TlsConnectOptions = StrictOmit<tls.ConnectionOptions, 'socket'> &
    CommonConnectOptions;

  /**
   * A backoff strategy: a `backoff` package instance, or anything shaped
   * like one. It decides how long to wait between reconnection attempts.
   */
  export interface BackoffStrategy {
    /**
     * Starts waiting for the next attempt.
     *
     * @param error - The error of the attempt that failed.
     */
    backoff(error?: any): void;
    /** Starts the delay sequence over. */
    reset(): void;
    /**
     * Gives up after a number of attempts.
     *
     * @param maxNumberOfRetry - The number of attempts.
     */
    failAfter(maxNumberOfRetry: number): void;
    /**
     * Adds a listener (`backoff`, `ready`, `fail`).
     *
     * @param event - The event name.
     * @param listener - The listener.
     */
    on(event: string, listener: (...args: any[]) => void): this;
  }

  /** The reconnect logic behind a client: the emitter of `reconnect-core`. */
  export interface ConnectionManager {
    /** Whether a failed or lost connection is retried. */
    reconnect: boolean;
    /**
     * Opens a connection.
     *
     * @param args - Whether to use TLS, and the client's options.
     */
    connect(args: {
      tls?: boolean;
      options: NetConnectOptions | TlsConnectOptions;
    }): this;
    /** Closes the connection. */
    disconnect(): this;
    /** Starts the delay sequence over. */
    reset(): void;
    /**
     * Adds a listener.
     *
     * @param event - The event name.
     * @param listener - The listener.
     */
    on(event: string, listener: (...args: any[]) => void): this;
  }

  /**
   * How a failed or lost connection is retried. Passed to `reconnect-core`
   * and the `backoff` package.
   *
   * @example
   * ```ts
   * const client = Hl7Client.createClient({
   *   host: 'localhost',
   *   port: 2575,
   *   connectTimeout: 5000,
   *   reconnect: { strategy: 'exponential', initialDelay: 500, maxDelay: 10000 },
   * });
   * ```
   */
  export interface ReconnectOptions {
    /**
     * The delay sequence between attempts, or a strategy of your own: a
     * `backoff` package instance (`backoff.exponential(...)`), or any object
     * with its `backoff()`, `reset()`, `failAfter()` and `on()`. Default
     * `'fibonacci'`.
     */
    strategy?: 'fibonacci' | 'exponential' | BackoffStrategy;
    /**
     * Treat the connection as made as soon as the socket is created, not on
     * its `connect` event.
     */
    immediate?: boolean | undefined;
    /** Stop after this many failed attempts. Default: never stop. */
    failAfter?: number | undefined;
    /**
     * Between 0 and 1: how much each delay is randomised. Default (from
     * `backoff`): 0.
     */
    randomisationFactor?: number | undefined;
    /** The first delay, in milliseconds. Default (from `backoff`): 100. */
    initialDelay?: number | undefined;
    /** The largest delay, in milliseconds. Default (from `backoff`): 10000. */
    maxDelay?: number | undefined;
  }
}

const socketReconnect = reconnectCore(
  (args: {
    tls?: boolean;
    options: Hl7Client.NetConnectOptions | Hl7Client.TlsConnectOptions;
  }) => {
    const { connectTimeout, keepAlive, keepAliveInitialDelay } = args.options;
    const factory =
      args.options.createConnection ??
      (args.options.proxy ? socksConnection(args.options.proxy) : undefined);
    if (factory) {
      const connection = openThrough(
        factory,
        args.options as any,
        !!args.tls,
        connectTimeout,
      );
      if (keepAlive) {
        connection.once('connect', () =>
          connection.socket!.setKeepAlive(true, keepAliveInitialDelay),
        );
      }
      if (connectTimeout) {
        const timer = setTimeout(() => {
          connection.destroy(
            new Error(`Connection timed out after ${connectTimeout} ms`),
          );
        }, connectTimeout).unref();
        const clear = () => clearTimeout(timer);
        connection.once('connect', clear);
        connection.once('error', clear);
        connection.once('close', clear);
      }
      return connection as unknown as net.Socket;
    }
    const tcpSocket = args.tls
      ? tls.connect({
          ...(args.options as Hl7Client.TlsConnectOptions),
          timeout: undefined,
        })
      : net.connect({
          ...(args.options as Hl7Client.NetConnectOptions),
          timeout: undefined,
        });
    // Applied on every connection, with or without a connect timeout
    if (keepAlive) {
      tcpSocket.once('connect', () =>
        tcpSocket.setKeepAlive(true, keepAliveInitialDelay),
      );
    }
    if (connectTimeout) {
      const timer = setTimeout(() => {
        tcpSocket.destroy(
          new Error(`Connection timed out after ${connectTimeout} ms`),
        );
      }, connectTimeout).unref();
      const clear = () => clearTimeout(timer);
      tcpSocket.once('connect', clear);
      tcpSocket.once('error', clear);
      tcpSocket.once('close', clear);
    }
    return tcpSocket;
  },
);
