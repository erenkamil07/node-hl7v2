import { Buffer } from 'node:buffer';
import tls from 'node:tls';
import type { HL7Version } from 'hl7v2';
import {
  CR,
  DEFAULT_HL7_CHARSET,
  findHL7Encoding,
  FS,
  HL7Batch,
  HL7BatchFile,
  HL7Message,
  MSASegment,
  MSHSegment,
  resolveHL7Encoding,
  VT,
} from 'hl7v2';
import type { Socket } from 'net';
import { AsyncEventEmitter } from 'node-events-async';
import { ackModeOf } from './helpers/acknowledgment.js';
import {
  answersBatch,
  identifyBatchFile,
  isBatchData,
} from './helpers/batch.js';
import { FrameStream } from './helpers/frame-stream.js';

/**
 * One MLLP connection. It wraps a `net.Socket` or `tls.TLSSocket`, splits the
 * incoming bytes into frames (VT, the content, then FS and CR), parses each
 * frame as a message or a batch, and sends messages and batches. A frame
 * without the VT is taken too, and what the socket writes after it leaves
 * the VT out, until the other side sends one with it again. The server
 * creates one for each connection (`req.socket`, the `connection` event), and
 * the client one for its connection. It does not route or acknowledge
 * messages itself: the server and the client do that on its `message` and
 * `batch` events.
 *
 * When a received frame cannot be parsed, the socket emits `error` and, when
 * the frame's MSH can be read, answers it with a NAK (`ACK^<event>`). A frame
 * whose MSH cannot be read, or a batch that cannot be parsed, gets no answer.
 * A socket that is idle past a timeout set on the underlying socket
 * (`socket.setTimeout()`) is destroyed.
 */
export class HL7Socket extends AsyncEventEmitter<HL7Socket.Events> {
  /** The wrapped socket. */
  declare protected _socket: Socket;
  /** The waits of `sendMessageWaitAck()`: each returns `true` for its response. */
  protected _messageHooks = new Set<(resp: HL7Message) => boolean>();
  /** The waits of `sendBatchWaitAck()`: each returns `true` for its reply. */
  protected _batchHooks = new Set<(reply: HL7BatchFile) => boolean>();
  /** Received messages that answered one of ours (see `sendMessageWaitAck()`). */
  protected _responses = new WeakSet<HL7Message>();
  /** Splits the incoming bytes into MLLP frames. */
  protected _frameStream: FrameStream;
  /**
   * The start byte (`<VT>`) written before each frame: left out once the
   * other side sends a frame without one, and written again once it sends
   * one with it. Nihon Kohden's HL7 gateway sends no `<VT>` and takes an ACK
   * that starts with one for no ACK: it closes the connection, and the
   * messages it had queued behind the first are not sent.
   */
  protected _frameStart = VT;
  /** The waits in flight, for `close()` to wait for. */
  protected _waitPromises = new Set<Promise<any>>();
  /**
   * The rejections of the waits in flight (`sendMessageWaitAck()`,
   * `sendBatchWaitAck()`), called on a socket error or close.
   */
  // One listener per socket event tells them all, so many waits do not pile
  // up listeners on the TCP socket (and Node's MaxListenersExceededWarning).
  protected _waitAborts = new Set<(error: Error) => void>();
  /** The options given to the constructor. */
  protected _options: HL7Socket.Options;
  /**
   * Milliseconds `sendMessageWaitAck()` and `sendBatchWaitAck()` wait for an
   * answer; `undefined` for no limit. A socket created by `HL7Server` has
   * none.
   */
  responseTimeout?: number;
  /** Free for the application's own data. */
  protected user?: any;

  /**
   * Wraps a socket of your own.
   *
   * @param socket - The connected `net.Socket` or `tls.TLSSocket`.
   * @param options - The socket's options.
   */
  constructor(socket: Socket, options: HL7Socket.Options) {
    super();
    this._options = options;
    this.responseTimeout = options?.responseTimeout;
    const frameStream = new FrameStream({
      frameStart: VT,
      frameEnd: FS + CR,
      maxBufferSize: options?.maxBufferSize,
    });
    frameStream.on('data', data => {
      this.emit('data', data);
      this._onData(data);
    });
    /*
     * A framing error (such as "Max buffer size exceeded") leaves the stream
     * unable to find the next frame, so the connection is closed.
     * Unhandled, it stopped the stream and left the socket open
     * and deaf.
     */
    frameStream.on('error', error => {
      this.emit('error', error);
      this.socket?.destroy();
    });
    this._frameStream = frameStream;
    this._bindSocket(socket);
  }

  /** The wrapped socket. */
  get socket(): Socket {
    return this._socket;
  }

  /** Whether the socket is open (not `closed`). */
  get connected(): boolean {
    return !this.socket.closed;
  }

  /** Whether the socket is closed. */
  get closed(): boolean {
    return this.socket.closed;
  }

  /** The `readyState` of the socket, or `'closed'`. */
  get readyState() {
    return this.socket?.readyState || 'closed';
  }

  /** The largest frame, in bytes, the socket accepts; `0` for no limit. See `setMaxBufferSize()`. */
  get maxBufferSize(): number {
    return this._frameStream.maxBufferSize || 0;
  }

  /** The local address of the socket. */
  get localAddress() {
    return this.socket?.localAddress;
  }

  /** The local port of the socket. */
  get localPort() {
    return this.socket?.localPort;
  }

  /** The local address family of the socket. */
  get localFamily() {
    return this.socket?.localFamily;
  }

  /**
   * The remote address of the socket. An IPv4-mapped IPv6 address
   * (`::ffff:10.0.0.1`) is given without its prefix.
   */
  get remoteAddress() {
    const addr = this.socket?.remoteAddress;
    return addr?.startsWith('::ffff:') ? addr.slice(7) : addr;
  }

  /** The remote port of the socket. */
  get remotePort() {
    return this.socket?.remotePort;
  }

  /** The remote address family of the socket. */
  get remoteFamily() {
    return this.socket?.remoteFamily;
  }

  /** Whether the socket is open and writable. */
  get writable() {
    return this.connected && this.socket?.writable;
  }

  /**
   * The local address of the socket.
   *
   * @returns As `net.Socket.address()`, or `{}` without one.
   */
  address() {
    return this.socket?.address() || {};
  }

  /**
   * Stops reading and destroys the socket. With `waitRunningHandlers`, it
   * first waits up to that long for the `sendMessageWaitAck()` and
   * `sendBatchWaitAck()` calls in progress.
   *
   * @param waitRunningHandlers - Milliseconds to wait for the calls in
   * progress. Without it, it does not wait.
   * @returns Resolves on the socket's `close` event, or at once when it is
   * closed already.
   */
  async close(waitRunningHandlers?: number): Promise<void> {
    if (this.closed) return;
    // Stop receiving data
    this.socket!.unpipe(this._frameStream);
    // Wait for running handlers to finish
    if (waitRunningHandlers && this._waitPromises.size > 0) {
      await new Promise<void>(resolve => {
        // Timeout timer will resolve this promise to stop waiting
        const timer = setTimeout(() => {
          resolve();
        }, waitRunningHandlers).unref();
        Promise.allSettled(Array.from(this._waitPromises)).then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return new Promise<void>(resolve => {
      this.socket.once('close', () => resolve());
      this.socket.destroy();
    });
  }

  /**
   * Writes a message in one MLLP block. An empty MSH-18 is set to
   * `UNICODE UTF-8` first, when the version's MSH has field 18 (2.3 and
   * later); the message object is changed. A non-empty MSH-18 is kept. The
   * message is encoded in its MSH-18 character set, or in `defaultCharset`
   * when MSH-18 names an unknown one (with a `warning` event). Emits `send`
   * and `write`.
   *
   * Inside a handler, answer a request with `req.send()` rather than this
   * method: for a message that came in a batch, `req.send()` puts the answer
   * into the reply batch, while this method sends it on its own.
   *
   * @param message - The message to send.
   * @throws Error when the socket is not connected or not writable. The
   * error is emitted as `error` too.
   *
   * @example
   * ```ts
   * server.on('connection', socket => socket.sendMessage(welcome));
   * ```
   */
  sendMessage(message: HL7Message) {
    try {
      if (!this.connected) throw new Error('Socket is not connected');
      if (!this.socket.writable) throw new Error('Socket is not writable');
      // Fill MSH-18 only when every repetition is empty - never rewrite what the message carries
      if (
        !message.charset &&
        message.header.definition.fields[MSHSegment.CharacterSet]
      ) {
        message.header
          .field(MSHSegment.CharacterSet)
          .setValue(DEFAULT_HL7_CHARSET);
      }
      this._warnUnknownCharset(message, 'send');
      const buf = message.toBuffer({
        defaultCharset: this._options?.defaultCharset,
      });
      const outBuffer = Buffer.concat([
        Buffer.from(this._frameStart),
        buf,
        Buffer.from(FS + CR),
      ]);
      this.socket.write(outBuffer);
      this.emit('send', message);
      this.emit('write', outBuffer);
    } catch (err: any) {
      this.emit('error', err);
      throw err;
    }
  }

  /**
   * Writes a batch file (FHS to FTS) or a batch (BHS to BTS) in one MLLP
   * block, encoded in its first message's character set. A file or batch
   * header without a control ID (FHS-11, BHS-11) is given one, for the reply
   * to refer to. Emits `sendBatch` and `write`.
   *
   * @param batch - The batch file or batch to send.
   * @returns The file sent. An `HL7Batch` is wrapped in an `HL7BatchFile`
   * without a file header.
   * @throws Error when the socket is not connected or not writable. The
   * error is emitted as `error` too.
   */
  sendBatch(batch: HL7BatchFile | HL7Batch): HL7BatchFile {
    const file = asFile(batch);
    try {
      if (!this.connected) throw new Error('Socket is not connected');
      if (!this.socket.writable) throw new Error('Socket is not writable');
      identifyBatchFile(file);
      const buf = file.toBuffer({
        defaultCharset: this._options?.defaultCharset,
      });
      const outBuffer = Buffer.concat([
        Buffer.from(this._frameStart),
        buf,
        Buffer.from(FS + CR),
      ]);
      this.socket.write(outBuffer);
      this.emit('sendBatch', file);
      this.emit('write', outBuffer);
    } catch (err: any) {
      this.emit('error', err);
      throw err;
    }
    return file;
  }

  /**
   * Sends a batch file or batch, as `sendBatch()` does, and waits for the
   * reply batch: the first received batch that refers to it (see
   * `answersBatch()`). The reply is not emitted as a `batch` event.
   *
   * @param batch - The batch file or batch to send.
   * @returns The reply batch file.
   * @throws Error `"Response timeout"` after `responseTimeout` milliseconds,
   * when it is set; `"Socket closed before response"`, or the socket's error,
   * when the socket closes or fails first. The promise rejects with it.
   */
  async sendBatchWaitAck(
    batch: HL7BatchFile | HL7Batch,
  ): Promise<HL7BatchFile> {
    const file = asFile(batch);
    identifyBatchFile(file);
    const responseTimeout = this.responseTimeout;
    const waitPromise = new Promise<HL7BatchFile>((resolve, reject) => {
      let responseTimer: NodeJS.Timeout | undefined;
      const hook = (reply: HL7BatchFile): boolean => {
        if (!answersBatch(reply, file)) return false;
        cleanup();
        resolve(reply);
        return true;
      };
      const onError = (error: any) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        clearTimeout(responseTimer);
        this._batchHooks.delete(hook);
        this._waitAborts.delete(onError);
      };
      this._batchHooks.add(hook);
      this._waitAborts.add(onError);
      if (responseTimeout) {
        responseTimer = setTimeout(() => {
          onError(new Error('Response timeout'));
        }, responseTimeout).unref();
      }
      try {
        this.sendBatch(file);
      } catch (e) {
        onError(e);
      }
    });
    this._waitPromises.add(waitPromise);
    waitPromise
      .finally(() => {
        this._waitPromises.delete(waitPromise);
      })
      .catch(() => undefined);
    return waitPromise;
  }

  /**
   * Sends a message and waits for its response: the first received message
   * whose MSA-2 is this message's control ID (MSH-10), whatever its type: an
   * `ACK`, or an application response such as `ADR^A19` for a `QRY^A19`.
   * The response is reported as a `message` event too, and `isResponse()`
   * returns `true` for it.
   *
   * In enhanced acknowledgment mode, `options.acknowledgment` chooses which
   * acknowledgment resolves (see {@link HL7Socket.WaitAckOptions}).
   *
   * @param message - The message to send.
   * @param options - Which acknowledgment to wait for.
   * @returns The response.
   * @throws Error at once when MSH-15 and MSH-16 are both `NE`, since no
   * acknowledgment will come.
   * @throws Error `"Response timeout"` after `responseTimeout` milliseconds,
   * when it is set; `"Socket closed before response"`, or the socket's error,
   * when the socket closes or fails first. The promise rejects with it.
   *
   * @example
   * ```ts
   * server.on('connection', async socket => {
   *   socket.responseTimeout = 5000;
   *   const ack = await socket.sendMessageWaitAck(query);
   * });
   * ```
   */
  async sendMessageWaitAck(
    message: HL7Message,
    options?: HL7Socket.WaitAckOptions,
  ): Promise<HL7Message> {
    const responseTimeout = this.responseTimeout;
    const controlId = message.header
      .field(MSHSegment.MessageControlID)
      .getValue();
    /*
     * Enhanced mode: the accept acknowledgment (CA/CE/CR) comes first, the
     * application one after it. By default the first one asked for resolves.
     */
    const mode = ackModeOf(message);
    if (mode.accept === 'NE' && mode.application === 'NE') {
      throw new Error(
        'No acknowledgment to wait for: MSH-15 and MSH-16 are both NE',
      );
    }
    const waitFor =
      options?.acknowledgment ??
      (mode.accept && mode.accept !== 'NE' ? 'accept' : 'application');

    const waitPromise = new Promise<HL7Message>((resolve, reject) => {
      let responseTimer: NodeJS.Timeout | undefined;
      const messageHook = (resp: HL7Message): boolean => {
        const msa = resp.getSegment('MSA');
        if (!msa) return false;
        if (msa.field(MSASegment.MessageControlID).getValue() !== controlId)
          return false;
        /*
         * Waiting for the application acknowledgment, a CA is passed over; a
         * CE or CR resolves, since no application acknowledgment will follow
         */
        if (
          waitFor === 'application' &&
          msa.field(MSASegment.AcknowledgmentCode).getValue() === 'CA'
        ) {
          return true;
        }
        cleanup();
        resolve(resp);
        return true;
      };

      const onError = (error: any) => {
        cleanup();
        reject(error);
      };

      const cleanup = () => {
        clearTimeout(responseTimer);
        this._messageHooks.delete(messageHook);
        this._waitAborts.delete(onError);
      };

      // Listening before sending, so no response can arrive unseen
      this._messageHooks.add(messageHook);
      this._waitAborts.add(onError);
      if (responseTimeout) {
        responseTimer = setTimeout(() => {
          onError(new Error('Response timeout'));
        }, responseTimeout).unref();
      }
      try {
        this.sendMessage(message);
      } catch (e) {
        onError(e);
      }
    });
    this._waitPromises.add(waitPromise);
    waitPromise
      .finally(() => {
        this._waitPromises.delete(waitPromise);
      })
      .catch(() => undefined);
    return waitPromise;
  }

  /**
   * Whether a received message was the response awaited by a
   * `sendMessageWaitAck()` call on this socket. The server and the client do
   * not route or acknowledge such a message.
   *
   * @param message - A received message.
   *
   * @example
   * ```ts
   * socket.on('message', message => {
   *   if (!socket.isResponse(message)) console.log('Unsolicited', message.messageType);
   * });
   * ```
   */
  isResponse(message: HL7Message): boolean {
    return this._responses.has(message);
  }

  /**
   * Turns TCP keep-alive on or off, as `net.Socket.setKeepAlive()`, and
   * stores the values in the options.
   *
   * @param enable - Whether to turn keep-alive on.
   * @param initialDelay - The delay, in milliseconds, before the first probe.
   */
  setKeepAlive(enable?: boolean, initialDelay?: number) {
    this._options.keepAlive = enable;
    this._options.keepAliveInitialDelay = initialDelay;
    this.socket.setKeepAlive(enable, initialDelay);
  }

  /**
   * Sets the largest frame, in bytes, the socket accepts.
   *
   * @param value - The size in bytes; `0` for no limit.
   */
  setMaxBufferSize(value: number) {
    this._frameStream.maxBufferSize = value;
  }

  /**
   * Emits a `warning` when MSH-18 names a character set this library does
   * not know. The message is still read and sent, with the default character
   * set.
   *
   * @param message - The message received or about to be sent.
   * @param direction - Whether the message is received or sent.
   */
  protected _warnUnknownCharset(
    message: HL7Message,
    direction: 'receive' | 'send',
  ) {
    const charset = message.charset;
    if (!charset || findHL7Encoding(charset)) return;
    const encoding = resolveHL7Encoding(
      undefined,
      this._options?.defaultCharset,
    );
    this.emit('warning', {
      code: 'UNKNOWN_CHARSET',
      message:
        `Unknown character set "${charset}" in MSH-18 of a message to ${direction}; ` +
        `${direction === 'receive' ? 'decoded' : 'encoded'} as ${encoding}`,
      charset,
      encoding,
      direction,
      hl7Message: message,
    });
  }

  /**
   * Parses a received frame as a message or a batch, and emits it. A
   * message that cannot be parsed is answered with a NAK when its MSH can be
   * read.
   *
   * @param data - The content of one MLLP frame.
   */
  protected _onData(data: Buffer) {
    /* Answered in the framing it came in */
    this._frameStart = data[0] === VT.charCodeAt(0) ? VT : '';
    if (isBatchData(data)) {
      this._onBatchData(data);
      return;
    }
    try {
      const message = new HL7Message();
      message.parse(data, {
        strict: this._options?.parseStrict,
        defaultCharset: this._options?.defaultCharset,
      });
      this._warnUnknownCharset(message, 'receive');
      for (const hook of this._messageHooks) {
        if (hook(message)) {
          this._responses.add(message);
          break;
        }
      }
      this.emit('message', message);
    } catch (err: any) {
      this.emit('error', err);
      if (!this.connected) return;
      // A frame whose header cannot be read gets no NAK - there is nothing to address it to
      let raw: ReturnType<typeof HL7Message.parseRaw>;
      try {
        raw = HL7Message.parseRaw(data);
      } catch {
        return;
      }
      const nak = new HL7Message(raw.version as HL7Version).createNak([err]);
      nak.header
        .field(MSHSegment.MessageType)
        .fromHL7String('ACK^' + (raw.messageType?.split('^')[1] || ''));
      this.sendMessage(nak);
    }
  }

  /**
   * Parses a received batch: the reply to one of ours, or one to answer,
   * which is emitted as `batch`.
   *
   * @param data - The content of one MLLP frame.
   */
  protected _onBatchData(data: Buffer) {
    let file: HL7BatchFile;
    try {
      file = HL7BatchFile.parse(data, {
        strict: this._options?.parseStrict,
        defaultCharset: this._options?.defaultCharset,
      });
    } catch (err: any) {
      /* No reply: a batch that cannot be read has nothing to answer by */
      this.emit('error', err);
      return;
    }
    for (const message of file.messages) {
      this._warnUnknownCharset(message, 'receive');
    }
    for (const hook of this._batchHooks) {
      if (hook(file)) return;
    }
    this.emit('batch', file);
  }

  /**
   * Wraps another socket in place of the current one: the client calls it
   * when it reconnects.
   *
   * @param socket - The new socket.
   */
  _bindSocket(socket: Socket) {
    if (socket === this._socket) return;
    this._unBindSocket();
    this._socket = socket;
    const hl7EventListeners: any = ((socket as any).__hl7EventListeners = {});
    hl7EventListeners.onConnect = () => this.emit('connect');
    hl7EventListeners.onReady = () => this.emit('ready');
    hl7EventListeners.onLookup = (err, address, family, host) =>
      this.emit('lookup', err, address, family, host);
    hl7EventListeners.onTimeout = () => socket.destroy();
    hl7EventListeners.onClose = () => {
      this.emit('close');
      this._abortWaits(new Error('Socket closed before response'));
    };
    hl7EventListeners.onError = (err: any) => {
      if (err.code === 'ECONNRESET') {
        err.message = `Connection reset by peer`;
      }
      this.emit('error', err);
      this._abortWaits(err);
    };

    socket.on('connect', hl7EventListeners.onConnect);
    /*
     * A TLS client is ready once the handshake is done and the server
     * verified - before it, a certificate the client refuses would only
     * surface as an error after a message was sent
     */
    hl7EventListeners.readyEvent =
      socket instanceof tls.TLSSocket ? 'secureConnect' : 'ready';
    socket.on(hl7EventListeners.readyEvent, hl7EventListeners.onReady);
    socket.on('lookup', hl7EventListeners.onLookup);
    socket.on('timeout', hl7EventListeners.onTimeout);
    socket.on('close', hl7EventListeners.onClose);
    socket.on('error', hl7EventListeners.onError);
    socket.pipe(this._frameStream);
  }

  /**
   * Rejects every wait in flight.
   *
   * @param error - The error to reject them with.
   */
  protected _abortWaits(error: Error) {
    for (const abort of [...this._waitAborts]) abort(error);
  }

  /** Stops listening to the current socket. */
  protected _unBindSocket() {
    if (!this.socket) return;
    this.socket.unpipe(this._frameStream);
    const hl7EventListeners = (this.socket as any).__hl7EventListeners;
    if (hl7EventListeners) {
      this.socket.removeListener('connect', hl7EventListeners.onConnect);
      this.socket.removeListener(
        hl7EventListeners.readyEvent,
        hl7EventListeners.onReady,
      );
      this.socket.removeListener('lookup', hl7EventListeners.onLookup);
      this.socket.removeListener('timeout', hl7EventListeners.onTimeout);
      this.socket.removeListener('close', hl7EventListeners.onClose);
      this.socket.removeListener('error', hl7EventListeners.onError);
    }
  }
}

export namespace HL7Socket {
  /** The events of an `HL7Socket`, with their arguments. */
  export interface Events {
    /** The socket connected. */
    connect: [];
    /** The socket is ready: `ready` for a TCP socket, `secureConnect` for a TLS socket. */
    ready: [];
    /** The socket closed. */
    close: [];
    /**
     * A socket error (`ECONNRESET` reads "Connection reset by peer"), a
     * framing error, a parse error or a send error.
     */
    error: [error: Error];
    /** The socket's DNS lookup. */
    lookup: [
      err: Error | null,
      address: string,
      family: number | null,
      host: string,
    ];
    /** A message was received and parsed. */
    message: [message: HL7Message];
    /** A batch was received that is not the reply awaited by `sendBatchWaitAck()`. */
    batch: [file: HL7BatchFile];
    /** A message was written. */
    send: [message: HL7Message];
    /** A batch was written. */
    sendBatch: [file: HL7BatchFile];
    /** A complete frame was received, start and end bytes included. */
    data: [buffer: Buffer];
    /** A frame was written. */
    write: [buffer: Buffer];
    /** The socket worked around a problem. See {@link HL7Socket.Warning}. */
    warning: [warning: Warning];
  }

  /**
   * The argument of the `warning` event: something the socket worked around
   * rather than failed on. A message whose MSH-18 names a character set this
   * library does not know (`ANSI`, for one) is still received and sent,
   * decoded or encoded with the default character set.
   *
   * @example
   * ```ts
   * server.on('warning', (warning, socket) => console.warn(warning.message));
   * ```
   */
  export interface Warning {
    /** What was worked around. */
    code: 'UNKNOWN_CHARSET';
    /**
     * A description, such as
     * `Unknown character set "ANSI" in MSH-18 of a message to receive; decoded as utf-8`.
     */
    message: string;
    /** The MSH-18 value. */
    charset: string;
    /** The encoding used instead. */
    encoding: string;
    /** Whether the message was received or sent. */
    direction: 'receive' | 'send';
    /** The message. */
    hl7Message: HL7Message;
  }

  /** The options of `sendMessageWaitAck()`. */
  export interface WaitAckOptions {
    /**
     * In enhanced mode (MSH-15 or MSH-16 valued), which acknowledgment
     * resolves `sendMessageWaitAck()`:
     *
     * - `'accept'`: the accept acknowledgment (`CA`, `CE`, `CR`).
     * - `'application'`: the application acknowledgment (`AA`, `AE`, `AR`).
     *   A `CA` before it is passed over; a `CE` or `CR` resolves it, since
     *   no application acknowledgment follows them.
     *
     * Default: `'accept'` when MSH-15 asks for it (valued and not `NE`),
     * otherwise `'application'`.
     */
    acknowledgment?: 'accept' | 'application';
  }

  /** The options of an `HL7Socket`. */
  export interface Options {
    /** The initial `responseTimeout`, in milliseconds. */
    responseTimeout?: number;
    /** Stored by `setKeepAlive()`. The constructor does not apply it. */
    keepAlive?: boolean | undefined;
    /** Stored by `setKeepAlive()`. */
    keepAliveInitialDelay?: number | undefined;
    /**
     * The largest frame, in bytes. A larger frame is dropped (not parsed),
     * the stream stops framing, since it cannot find the next frame after
     * it, and the socket emits `error` ("Max buffer size exceeded") and is
     * destroyed.
     */
    maxBufferSize?: number;
    /** Parse received messages and batches in strict mode. */
    parseStrict?: boolean;
    /**
     * The character set used when MSH-18 is empty on a received message, or
     * names one this library does not know: an HL7 table 0211 value or an
     * iconv-lite encoding name. Default: UTF-8, which reads ASCII as well.
     */
    defaultCharset?: string;
  }
}

/* A batch as a file with no file header */
function asFile(batch: HL7BatchFile | HL7Batch): HL7BatchFile {
  if (batch instanceof HL7BatchFile) return batch;
  const file = new HL7BatchFile();
  file.batches.push(batch);
  return file;
}
