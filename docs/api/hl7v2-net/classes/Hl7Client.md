[**node-hl7v2**](../../README.md)

***

[node-hl7v2](../../README.md) / [hl7v2-net](../README.md) / Hl7Client

# Hl7Client

An MLLP client over TCP or TLS. It connects to a server, re-establishes a
lost connection (using `reconnect-core`), and sends messages and batches.
Like the server, it passes the messages the server sends to it to handlers
added with `use()`, and acknowledges them.

The constructor is protected: create a client with `createClient()` or
`createTlsClient()`.

## Example

```ts
const client = Hl7Client.createClient({
  host: 'localhost',
  port: 2575,
  responseTimeout: 10000,
});
await client.connect();
const ack = await client.sendMessageWaitAck(msg);
console.log(ack.get('MSA-1')); // AA
await client.close();
```

## Extends

- `AsyncEventEmitter`\<[`Events`](../namespaces/Hl7Client/interfaces/Events.md)\>

## Accessors

### closed

#### Get Signature

```ts
get closed(): boolean;
```

Whether there is no open connection; `true` before `connect()`.

##### Returns

`boolean`

***

### connected

#### Get Signature

```ts
get connected(): boolean;
```

Whether a connection is open.

##### Returns

`boolean`

***

### connectTimeout

#### Get Signature

```ts
get connectTimeout(): number | undefined;
```

The `connectTimeout` option. See `setConnectTimeout()`.

##### Returns

`number` \| `undefined`

***

### localAddress

#### Get Signature

```ts
get localAddress(): string | undefined;
```

The local address of the current connection; `undefined` without one.

##### Returns

`string` \| `undefined`

***

### localFamily

#### Get Signature

```ts
get localFamily(): string | undefined;
```

The local address family of the current connection; `undefined` without one.

##### Returns

`string` \| `undefined`

***

### localPort

#### Get Signature

```ts
get localPort(): number | undefined;
```

The local port of the current connection; `undefined` without one.

##### Returns

`number` \| `undefined`

***

### maxBufferSize

#### Get Signature

```ts
get maxBufferSize(): number;
```

The `maxBufferSize` option, `0` when not set. See `setMaxBufferSize()`.

##### Returns

`number`

***

### readyState

#### Get Signature

```ts
get readyState(): SocketReadyState;
```

The `readyState` of the TCP socket (`'opening'`, `'open'`, `'readOnly'`,
`'writeOnly'`), or `'closed'` when there is no connection.

##### Returns

`SocketReadyState`

***

### remoteAddress

#### Get Signature

```ts
get remoteAddress(): string | undefined;
```

The remote address of the current connection (an IPv4-mapped IPv6
address without its `::ffff:` prefix), or the `host` option without one.

##### Returns

`string` \| `undefined`

***

### remoteFamily

#### Get Signature

```ts
get remoteFamily(): string | undefined;
```

The remote address family of the current connection.

##### Returns

`string` \| `undefined`

***

### remotePort

#### Get Signature

```ts
get remotePort(): number | undefined;
```

The remote port of the current connection, or the `port` option without one.

##### Returns

`number` \| `undefined`

***

### responseTimeout

#### Get Signature

```ts
get responseTimeout(): number | undefined;
```

The `responseTimeout` option. See `setResponseTimeout()`.

##### Returns

`number` \| `undefined`

***

### uri

#### Get Signature

```ts
get uri(): string;
```

`host:port` from the options.

##### Returns

`string`

## Methods

### address()

```ts
address(): 
  | {
}
  | undefined;
```

The local address of the current connection.

#### Returns

  \| \{
\}
  \| `undefined`

As `HL7Socket.address()`, or `undefined` without a connection.

***

### beforeResponse()

```ts
beforeResponse(hook): void;
```

Adds a hook called with every answer the client sends to a request the
other side made, as `HL7Server.beforeResponse()` does.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`hook`

</td>
<td>

[`HL7ResponseHook`](../type-aliases/HL7ResponseHook.md)

</td>
<td>

The hook.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### close()

```ts
close(waitRunningHandlers?): Promise<void>;
```

Turns reconnection off and closes the connection. A connection still
being opened is dropped, and `connect()` waiting for it rejects.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`waitRunningHandlers?`

</td>
<td>

`number`

</td>
<td>

Milliseconds to wait first for the
`sendMessageWaitAck()` and `sendBatchWaitAck()` calls in progress (see
`HL7Socket.close()`). Without it, it does not wait.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<`void`\>

***

### connect()

```ts
connect(): Promise<void>;
```

Connects. Resolves at once when already connected. Calls made while
connecting wait for the same connection.

Reconnection is turned on by `connect()`: when the connection fails or is
lost, the client tries again, waiting as `reconnect` sets, until
`close()` (or until `reconnect.failAfter` attempts). This holds after a
rejected `connect()` too: call `close()` to stop retrying.

#### Returns

`Promise`\<`void`\>

Resolves on the `ready` event: for TCP once connected, for TLS
once the handshake is done and the server certificate accepted. Rejects
with the first `error` event (a refused connection, a refused
certificate, a connect timeout), or with `Client closed while connecting`
when `close()` is called first.

#### Example

```ts
try {
  await client.connect();
} catch (e) {
  await client.close(); // stop the reconnection attempts
  throw e;
}
```

***

### onError()

```ts
onError(handler, priority?): void;
```

Adds an error handler, or a router's error handlers, as
`HL7Server.onError()` does. Error handlers see the error but do not clear
it: the request is answered with a NAK for it (unless it was answered
already) and the client emits `error`.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Default value</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`handler`

</td>
<td>

 \| [`HL7Router`](HL7Router.md) \| [`HL7ErrorMiddleware`](../type-aliases/HL7ErrorMiddleware.md)

</td>
<td>

`undefined`

</td>
<td>

The error handler, or a router.

</td>
</tr>
<tr>
<td>

`priority?`

</td>
<td>

`number`

</td>
<td>

`0`

</td>
<td>

The order the handler runs in. Default `0`.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

#### Example

```ts
client.onError((error, req) => {
  console.error(`${req.message.controlId} failed:`, error.message);
});
```

***

### sendBatch()

```ts
sendBatch(batch): Promise<HL7BatchFile>;
```

Sends a batch file (FHS to FTS) or a batch (BHS to BTS) in one MLLP
block, connecting first when not connected, without waiting for the
reply. A file or batch header without a control ID (FHS-11, BHS-11) is
given one. See `HL7Socket.sendBatch()`.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`batch`

</td>
<td>

 \| [`HL7BatchFile`](../../hl7v2/classes/HL7BatchFile.md) \| [`HL7Batch`](../../hl7v2/classes/HL7Batch.md)

</td>
<td>

The batch file or batch to send.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<[`HL7BatchFile`](../../hl7v2/classes/HL7BatchFile.md)\>

The file sent: the given `HL7BatchFile`, or an `HL7BatchFile`
with no file header holding the given `HL7Batch`.

***

### sendBatchWaitAck()

```ts
sendBatchWaitAck(batch): Promise<HL7BatchFile>;
```

Sends a batch file or batch as `sendBatch()` does, and resolves with the
reply batch: the first received batch whose FHS-12 is the sent FHS-11,
or, when the sent file has no file header, whose first BHS-12 is the sent
first BHS-11. The reply is not reported as a `batch` event.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`batch`

</td>
<td>

 \| [`HL7BatchFile`](../../hl7v2/classes/HL7BatchFile.md) \| [`HL7Batch`](../../hl7v2/classes/HL7Batch.md)

</td>
<td>

The batch file or batch to send.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<[`HL7BatchFile`](../../hl7v2/classes/HL7BatchFile.md)\>

The reply batch file.

#### Throws

Error on `responseTimeout`, on a connection error or on close, as
`sendMessageWaitAck()` does. The promise rejects with it.

#### Example

```ts
const batch = HL7Batch.create();
batch.messages.push(msg1, msg2, msg3);
const reply = await client.sendBatchWaitAck(batch);
for (const ack of reply.messages) console.log(ack.get('MSA-2'), ack.get('MSA-1'));
```

***

### sendMessage()

```ts
sendMessage(message): Promise<void>;
```

Sends a message without waiting for an answer, connecting first when not
connected. An empty MSH-18 is set to `UNICODE UTF-8` before sending, in
versions whose MSH has field 18 (2.3 and later); the message object is
changed. A message is encoded in its MSH-18 character set. See
`HL7Socket.sendMessage()`.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`message`

</td>
<td>

[`HL7Message`](../../hl7v2/classes/HL7Message.md)

</td>
<td>

The message to send.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<`void`\>

Rejects when the connection cannot be made or the socket is not
writable.

***

### sendMessageWaitAck()

```ts
sendMessageWaitAck(request, options?): Promise<HL7Message<HL7Version>>;
```

Sends a message, connecting first when not connected, and resolves with
its response: the first received message whose MSA-2 is the sent
message's control ID (MSH-10), whatever its type: an `ACK`, or an
application response such as `ADR^A19` for a `QRY^A19`. A response is not
passed to the client's handlers and is not acknowledged.

In enhanced acknowledgment mode, `options.acknowledgment` chooses which
acknowledgment resolves (see [HL7Socket.WaitAckOptions](../namespaces/HL7Socket/interfaces/WaitAckOptions.md)).

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`request`

</td>
<td>

[`HL7Message`](../../hl7v2/classes/HL7Message.md)

</td>
<td>

The message to send.

</td>
</tr>
<tr>
<td>

`options?`

</td>
<td>

[`WaitAckOptions`](../namespaces/HL7Socket/interfaces/WaitAckOptions.md)

</td>
<td>

Which acknowledgment to wait for.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<[`HL7Message`](../../hl7v2/classes/HL7Message.md)\<[`HL7Version`](../../hl7v2-dictionary/type-aliases/HL7Version.md)\>\>

The response.

#### Throws

Error `"Response timeout"` after `responseTimeout` milliseconds,
when it is set (without it, it waits indefinitely);
`"Socket closed before response"`, or the socket's error, when the
connection closes or fails first; at once when MSH-15 and MSH-16 are both
`NE`, since no acknowledgment will come. The promise rejects with it.

#### Example

```ts
msg.header.field(MSHSegment.AcceptAcknowledgmentType).setValue('AL');
msg.header.field(MSHSegment.ApplicationAcknowledgmentType).setValue('AL');
const ack = await client.sendMessageWaitAck(msg, {
  acknowledgment: 'application',
});
console.log(ack.get('MSA-1')); // AA, not the CA that came first
```

***

### setConnectTimeout()

```ts
setConnectTimeout(value): void;
```

Sets `connectTimeout` for the next connection attempts.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`value`

</td>
<td>

`number` \| `null`

</td>
<td>

Milliseconds, or `null` to remove it.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### setKeepAlive()

```ts
setKeepAlive(enable?, initialDelay?): void;
```

Sets TCP keep-alive (`keepAlive`, `keepAliveInitialDelay`), for the
current connection too.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`enable?`

</td>
<td>

`boolean`

</td>
<td>

Whether to turn keep-alive on.

</td>
</tr>
<tr>
<td>

`initialDelay?`

</td>
<td>

`number`

</td>
<td>

The delay, in milliseconds, before the first probe.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### setMaxBufferSize()

```ts
setMaxBufferSize(value): void;
```

Sets `maxBufferSize`, for the current connection too.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`value`

</td>
<td>

`number`

</td>
<td>

The size in bytes.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### setResponseTimeout()

```ts
setResponseTimeout(value): void;
```

Sets `responseTimeout`, for the current connection too.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`value`

</td>
<td>

`number` \| `null`

</td>
<td>

Milliseconds, or `null` to remove it.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### use()

#### Call Signature

```ts
use(handler, priority?): void;
```

Adds a handler for the messages the server sends to the client, as
`HL7Server.use()` does. They are processed and acknowledged as on the
server (a message without a control ID in MSH-10 is given one first),
with these differences: the client has no handler timeout (a handler
that never calls `next()` leaves its message unanswered), and its
acknowledgments keep MSH-3 and MSH-4 from the received MSH-5 and MSH-6
(there is no `applicationName` or `facilityName` option).

##### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`handler`

</td>
<td>

 \| [`HL7Router`](HL7Router.md) \| [`HL7Middleware`](../type-aliases/HL7Middleware.md)

</td>
<td>

The handler, or a router.

</td>
</tr>
<tr>
<td>

`priority?`

</td>
<td>

`number`

</td>
<td>

The order the handler runs in. Default `0`.

</td>
</tr>
</tbody>
</table>

##### Returns

`void`

##### Example

```ts
client.use('ADT^A08', req => updatePatient(req.message));
```

#### Call Signature

```ts
use(
   filter, 
   handler, 
   priority?
): void;
```

Adds a handler, or a router's handlers, for the messages `filter`
matches. See the form without a filter for the order handlers run in.

##### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`filter`

</td>
<td>

[`HL7MessageFilter`](../type-aliases/HL7MessageFilter.md)

</td>
<td>

Which messages the handler takes. See
[HL7MessageFilter](../type-aliases/HL7MessageFilter.md).

</td>
</tr>
<tr>
<td>

`handler`

</td>
<td>

 \| [`HL7Router`](HL7Router.md) \| [`HL7Middleware`](../type-aliases/HL7Middleware.md)

</td>
<td>

The handler, or a router.

</td>
</tr>
<tr>
<td>

`priority?`

</td>
<td>

`number`

</td>
<td>

The order the handler runs in. Default `0`.

</td>
</tr>
</tbody>
</table>

##### Returns

`void`

***

### createClient()

```ts
static createClient(options): Hl7Client;
```

Creates a client for plain TCP. It does not connect: call `connect()`,
or send.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`options`

</td>
<td>

[`NetConnectOptions`](../namespaces/Hl7Client/type-aliases/NetConnectOptions.md)

</td>
<td>

The options of `net.connect()` (`host`, `port` and so
on) plus the client's own.

</td>
</tr>
</tbody>
</table>

#### Returns

`Hl7Client`

The client.

#### Throws

TypeError when both `proxy` and `createConnection` are given.

#### Example

```ts
const client = Hl7Client.createClient({ host: 'localhost', port: 2575 });
```

***

### createTlsClient()

```ts
static createTlsClient(options): Hl7Client;
```

Creates a client for TLS. It does not connect: call `connect()`, or
send.

#### Parameters

<table>
<thead>
<tr>
<th align="left">Parameter</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

`options`

</td>
<td>

[`TlsConnectOptions`](../namespaces/Hl7Client/type-aliases/TlsConnectOptions.md)

</td>
<td>

The options of `tls.connect()` (`host`, `port`, `ca`,
`servername`, `rejectUnauthorized` and so on) plus the client's own.

</td>
</tr>
</tbody>
</table>

#### Returns

`Hl7Client`

The client.

#### Throws

TypeError when both `proxy` and `createConnection` are given.

#### Example

```ts
const client = Hl7Client.createTlsClient({
  host: 'hl7.example.org',
  port: 2576,
  ca: readFileSync('ca.pem'),
});
```
