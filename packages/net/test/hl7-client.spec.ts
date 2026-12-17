import { once } from 'node:events';
import net from 'node:net';
import backoff from 'backoff';
import { expect } from 'expect';
import { CR, FS, HL7Message, MSASegment, MSHSegment, VT } from 'hl7v2';
import { Hl7Client, HL7Server } from '../src/index.js';

describe('net:client', () => {
  let server: HL7Server | undefined;
  let client: Hl7Client;

  afterEach(async () => {
    await client?.close();
    await server?.close();
  });

  it('should construct', async () => {
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    expect(client).toBeDefined();
  });

  it('should connect', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    await client.connect();
    expect(client.connected).toBeTruthy();
    expect(client.readyState).toStrictEqual('open');
  });

  it('Should manually reconnect after close', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    await client.connect();
    expect(client.connected).toBeTruthy();
    await client.close();
    expect(client.connected).not.toBeTruthy();
    await client.connect();
    expect(client.connected).toBeTruthy();
  });

  it('should automatically reconnect when connection lost', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    await client.connect();
    expect(client.connected).toBeTruthy();
    const events: string[] = [];
    await new Promise<void>(resolve => {
      client.on('reconnecting', () => events.push('reconnecting'));
      client.on('reconnect', () => events.push('reconnect'));
      client.on('connect', () => {
        events.push('connect');
        resolve();
      });
      (client as any)._socket.socket.destroy();
    });
    expect(events).toStrictEqual(['reconnecting', 'reconnect', 'connect']);
    expect(client.connected).toBeTruthy();
  });

  it('should reconnect with a backoff strategy given as an instance', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    let delays = 0;
    const strategy = backoff.exponential({ initialDelay: 10, maxDelay: 50 });
    strategy.on('backoff', () => delays++);
    client = Hl7Client.createClient({
      host: 'localhost',
      port: 12345,
      reconnect: { strategy },
    });
    await client.connect();
    const reconnected = new Promise<void>(resolve =>
      client.once('connect', () => resolve()),
    );
    (client as any)._socket.socket.destroy();
    await reconnected;
    expect(client.connected).toBeTruthy();
    expect(delays).toBeGreaterThan(0);
  });

  it('should share one connection between calls made while connecting', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    let connections = 0;
    server.on('connection', () => connections++);
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    const acks = await Promise.all(
      Array.from({ length: 5 }, (_, i) => {
        const msg = new HL7Message();
        msg.header.field(MSHSegment.MessageType).fromHL7String('ORU^R01');
        msg.header.field(MSHSegment.MessageControlID).setValue('C' + i);
        msg.addSegment('PID');
        return client.sendMessageWaitAck(msg);
      }),
    );
    expect(acks.map(a => a.messageType)).toEqual(Array(5).fill('ACK^R01'));
    expect(connections).toBe(1);
  });

  it('should not add socket listeners per wait in flight', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    const count = 15;
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let arrived = 0;
    server.use(async () => {
      if (++arrived === count) release();
      await gate;
    });
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    await client.connect();
    const tcpSocket = (client as any)._socket.socket;
    const before = {
      error: tcpSocket.listenerCount('error'),
      close: tcpSocket.listenerCount('close'),
    };
    const waits = Array.from({ length: count }, (_, i) => {
      const msg = new HL7Message();
      msg.header.field(MSHSegment.MessageType).fromHL7String('ORU^R01');
      msg.header.field(MSHSegment.MessageControlID).setValue('C' + i);
      msg.addSegment('PID');
      return client.sendMessageWaitAck(msg);
    });
    await gate;
    expect({
      error: tcpSocket.listenerCount('error'),
      close: tcpSocket.listenerCount('close'),
    }).toEqual(before);
    await Promise.all(waits);
  });

  it('should reject the waits in flight when the connection closes', async () => {
    server = HL7Server.createServer();
    await server.listen(12345);
    server.use(() => new Promise(() => undefined));
    client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
    await client.connect();
    const msg = new HL7Message();
    msg.header.field(MSHSegment.MessageType).fromHL7String('ORU^R01');
    msg.addSegment('PID');
    const wait = client.sendMessageWaitAck(msg);
    await new Promise(resolve => setTimeout(resolve, 50));
    (client as any)._socket.socket.destroy();
    await expect(wait).rejects.toThrow('Socket closed before response');
  });

  it('should close a connection that is still being opened', async function () {
    /* An address that does not answer: the attempt stays open until it times out */
    client = Hl7Client.createClient({
      host: '10.255.255.1',
      port: 12345,
      connectTimeout: 60000,
    });
    client.connect().catch(() => undefined);
    const attempt = (client as any)._connectionManager
      ._connection as net.Socket;
    await new Promise(resolve => setTimeout(resolve, 50));
    /* Where the network refuses the address at once, nothing is pending */
    if (!attempt.connecting) this.skip();
    await client.close();
    /* Node frees its ConnectWrap and TCPSocketWrap once the socket has closed */
    expect(attempt.destroyed).toBe(true);
    if (!attempt.closed) await once(attempt, 'close');
    expect(attempt.connecting).toBe(false);
  });

  it('should reject a connect() that close() interrupts', async () => {
    client = Hl7Client.createClient({
      host: 'localhost',
      port: 12345,
      createConnection: () => new Promise<net.Socket>(() => undefined),
    });
    const connecting = client.connect();
    const joined = client.connect();
    await new Promise(resolve => setTimeout(resolve, 10));
    await client.close();
    await expect(connecting).rejects.toThrow('Client closed while connecting');
    await expect(joined).rejects.toThrow('Client closed while connecting');
    expect(client.listenerCount('ready')).toBe(0);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('should drop a connection still being opened through a factory', async () => {
    let opened: net.Socket | undefined;
    let open!: () => void;
    client = Hl7Client.createClient({
      host: 'localhost',
      port: 12345,
      createConnection: () =>
        new Promise<net.Socket>(resolve => {
          open = () => resolve((opened = new net.Socket()));
        }),
    });
    client.connect().catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 10));
    await client.close();
    open();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(opened!.destroyed).toBe(true);
  });

  describe('a server that is not an HL7Server', () => {
    let raw: net.Server | undefined;
    let peer: net.Socket | undefined;

    afterEach(async () => {
      peer?.destroy();
      await new Promise(resolve => (raw ? raw.close(resolve) : resolve(0)));
      raw = peer = undefined;
    });

    /** Listens on 12345 and connects the client; resolves with the server's side */
    async function connect() {
      const connected = new Promise<net.Socket>(resolve => {
        raw = net.createServer(socket => resolve(socket));
      });
      await new Promise<void>(resolve => raw!.listen(12345, resolve));
      client = Hl7Client.createClient({ host: 'localhost', port: 12345 });
      await client.connect();
      peer = await connected;
      return peer;
    }

    /** Sends `text` as written and resolves with the client's answer as written */
    function requestRaw(socket: net.Socket, text: string) {
      return new Promise<string>(resolve => {
        let data = '';
        const onData = (chunk: Buffer) => {
          data += chunk.toString();
          if (data.endsWith(FS + CR)) {
            socket.off('data', onData);
            resolve(data);
          }
        };
        socket.on('data', onData);
        socket.write(text);
      });
    }

    /** Sends `text` as written and resolves with the client's answer */
    async function request(socket: net.Socket, text: string) {
      const data = await requestRaw(socket, text);
      return HL7Message.parse(data.replace(VT, '').replace(FS + CR, ''));
    }

    const ORU =
      'MSH|^~\\&|NIHON KOHDEN|NIHON KOHDEN|||20261214100101||ORU^R01^ORU_R01|MSG-1|P|2.4\r';
    const msaOf = (ack: HL7Message) => [
      ack.getSegment('MSA')?.field(MSASegment.AcknowledgmentCode).toHL7String(),
      ack.getSegment('MSA')?.field(MSASegment.MessageControlID).toHL7String(),
    ];

    /* Nihon Kohden's HL7 gateway ends a message with <FS><CR> and sends no
     * <VT>; it closes the connection when no ACK comes within 5 s */
    it('should answer a message that comes without the MLLP start byte', async () => {
      const socket = await connect();
      const ack = await request(socket, ORU + FS + CR);
      expect(msaOf(ack)).toEqual(['AA', 'MSG-1']);
    });

    /* The gateway takes an ACK that starts with <VT> for no ACK and closes
     * the connection; the messages it had queued behind it are not sent */
    it('should answer a message without the start byte in the framing it came in', async () => {
      const socket = await connect();
      const first = await requestRaw(socket, ORU + FS + CR);
      expect(first.startsWith('MSH|')).toBe(true);
      expect(first.endsWith(FS + CR)).toBe(true);
      /* One that brings its start byte back is answered with one */
      const second = await requestRaw(socket, VT + ORU + FS + CR);
      expect(second.startsWith(VT + 'MSH|')).toBe(true);
    });

    it('should answer over the connection a message came on, though the client lost track of it', async () => {
      const socket = await connect();
      /* The reconnect logic reported the connection lost (as it does on
       * 'end' or 'error') while it is still open */
      (client as any)._connectionManager.emit('disconnect');
      const ack = await request(socket, VT + ORU + FS + CR);
      expect(msaOf(ack)).toEqual(['AA', 'MSG-1']);
    });
  });

  it('Should receive messages from server', done => {
    Promise.resolve().then(async () => {
      const clientMessages: HL7Message[] = [];
      // Server side
      server = HL7Server.createServer();
      await server.listen(12345);
      server.on('connection', socket => {
        setTimeout(() => {
          const msg = new HL7Message();
          socket
            .sendMessageWaitAck(msg)
            .then(resp => {
              expect(clientMessages.length).toBe(1);
              expect(clientMessages[0].toHL7String()).toStrictEqual(
                msg.toHL7String(),
              );
              expect(resp).toBeInstanceOf(HL7Message);
              done();
            })
            .catch(done);
        }, 50);
      });
      client = Hl7Client.createClient({ host: 'localhost', port: 12345 });

      // Client side
      client.use(req => {
        clientMessages.push(req.message);
      });
      await client.connect();
    });
  });
});
