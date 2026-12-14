[**node-hl7v2**](../../README.md)

***

[node-hl7v2](../../README.md) / [hl7v2-net](../README.md) / HL7Socket

# HL7Socket

One MLLP connection. It wraps a `net.Socket` or `tls.TLSSocket`, splits the
incoming bytes into frames (VT, the content, then FS and CR), parses each
frame as a message or a batch, and sends messages and batches. A frame
without the VT is taken too, and what the socket writes after it leaves
the VT out, until the other side sends one with it again. The server
creates one for each connection (`req.socket`, the `connection` event), and
the client one for its connection. It does not route or acknowledge
messages itself: the server and the client do that on its `message` and
`batch` events.

When a received frame cannot be parsed, the socket emits `error` and, when
the frame's MSH can be read, answers it with a NAK (`ACK^<event>`). A frame
whose MSH cannot be read, or a batch that cannot be parsed, gets no answer.
A socket that is idle past a timeout set on the underlying socket
(`socket.setTimeout()`) is destroyed.

## Extends

- `AsyncEventEmitter`\<[`Events`](../namespaces/HL7Socket/interfaces/Events.md)\>

## Constructors

### Constructor

```ts
new HL7Socket(socket, options): HL7Socket;
```

Wraps a socket of your own.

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

`socket`

</td>
<td>

`Socket`

</td>
<td>

The connected `net.Socket` or `tls.TLSSocket`.

</td>
</tr>
<tr>
<td>

`options`

</td>
<td>

[`Options`](../namespaces/HL7Socket/interfaces/Options.md)

</td>
<td>

The socket's options.

</td>
</tr>
</tbody>
</table>

#### Returns

`HL7Socket`

#### Overrides

`AsyncEventEmitter<HL7Socket.Events>.constructor`

## Properties

<table>
<thead>
<tr>
<th align="left">Property</th>
<th align="left">Type</th>
<th align="left">Description</th>
</tr>
</thead>
<tbody>
<tr>
<td>

<a id="property-responsetimeout"></a> `responseTimeout?`

</td>
<td>

`number`

</td>
<td>

Milliseconds `sendMessageWaitAck()` and `sendBatchWaitAck()` wait for an
answer; `undefined` for no limit. A socket created by `HL7Server` has
none.

</td>
</tr>
</tbody>
</table>

## Accessors

### closed

#### Get Signature

```ts
get closed(): boolean;
```

Whether the socket is closed.

##### Returns

`boolean`

***

### connected

#### Get Signature

```ts
get connected(): boolean;
```

Whether the socket is open (not `closed`).

##### Returns

`boolean`

***

### localAddress

#### Get Signature

```ts
get localAddress(): string | undefined;
```

The local address of the socket.

##### Returns

`string` \| `undefined`

***

### localFamily

#### Get Signature

```ts
get localFamily(): string | undefined;
```

The local address family of the socket.

##### Returns

`string` \| `undefined`

***

### localPort

#### Get Signature

```ts
get localPort(): number | undefined;
```

The local port of the socket.

##### Returns

`number` \| `undefined`

***

### maxBufferSize

#### Get Signature

```ts
get maxBufferSize(): number;
```

The largest frame, in bytes, the socket accepts; `0` for no limit. See `setMaxBufferSize()`.

##### Returns

`number`

***

### readyState

#### Get Signature

```ts
get readyState(): SocketReadyState;
```

The `readyState` of the socket, or `'closed'`.

##### Returns

`SocketReadyState`

***

### remoteAddress

#### Get Signature

```ts
get remoteAddress(): string | undefined;
```

The remote address of the socket. An IPv4-mapped IPv6 address
(`::ffff:10.0.0.1`) is given without its prefix.

##### Returns

`string` \| `undefined`

***

### remoteFamily

#### Get Signature

```ts
get remoteFamily(): string | undefined;
```

The remote address family of the socket.

##### Returns

`string` \| `undefined`

***

### remotePort

#### Get Signature

```ts
get remotePort(): number | undefined;
```

The remote port of the socket.

##### Returns

`number` \| `undefined`

***

### socket

#### Get Signature

```ts
get socket(): Socket;
```

The wrapped socket.

##### Returns

`Socket`

***

### writable

#### Get Signature

```ts
get writable(): boolean;
```

Whether the socket is open and writable.

##### Returns

`boolean`

## Methods

### \_bindSocket()

```ts
_bindSocket(socket): void;
```

Wraps another socket in place of the current one: the client calls it
when it reconnects.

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

`socket`

</td>
<td>

`Socket`

</td>
<td>

The new socket.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`

***

### address()

```ts
address(): object;
```

The local address of the socket.

#### Returns

`object`

As `net.Socket.address()`, or `{}` without one.

***

### close()

```ts
close(waitRunningHandlers?): Promise<void>;
```

Stops reading and destroys the socket. With `waitRunningHandlers`, it
first waits up to that long for the `sendMessageWaitAck()` and
`sendBatchWaitAck()` calls in progress.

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

Milliseconds to wait for the calls in
progress. Without it, it does not wait.

</td>
</tr>
</tbody>
</table>

#### Returns

`Promise`\<`void`\>

Resolves on the socket's `close` event, or at once when it is
closed already.

***

### isResponse()

```ts
isResponse(message): boolean;
```

Whether a received message was the response awaited by a
`sendMessageWaitAck()` call on this socket. The server and the client do
not route or acknowledge such a message.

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

A received message.

</td>
</tr>
</tbody>
</table>

#### Returns

`boolean`

#### Example

```ts
socket.on('message', message => {
  if (!socket.isResponse(message)) console.log('Unsolicited', message.messageType);
});
```

***

### sendBatch()

```ts
sendBatch(batch): HL7BatchFile;
```

Writes a batch file (FHS to FTS) or a batch (BHS to BTS) in one MLLP
block, encoded in its first message's character set. A file or batch
header without a control ID (FHS-11, BHS-11) is given one, for the reply
to refer to. Emits `sendBatch` and `write`.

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

[`HL7BatchFile`](../../hl7v2/classes/HL7BatchFile.md)

The file sent. An `HL7Batch` is wrapped in an `HL7BatchFile`
without a file header.

#### Throws

Error when the socket is not connected or not writable. The
error is emitted as `error` too.

***

### sendBatchWaitAck()

```ts
sendBatchWaitAck(batch): Promise<HL7BatchFile>;
```

Sends a batch file or batch, as `sendBatch()` does, and waits for the
reply batch: the first received batch that refers to it (see
`answersBatch()`). The reply is not emitted as a `batch` event.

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

Error `"Response timeout"` after `responseTimeout` milliseconds,
when it is set; `"Socket closed before response"`, or the socket's error,
when the socket closes or fails first. The promise rejects with it.

***

### sendMessage()

```ts
sendMessage(message): void;
```

Writes a message in one MLLP block. An empty MSH-18 is set to
`UNICODE UTF-8` first, when the version's MSH has field 18 (2.3 and
later); the message object is changed. A non-empty MSH-18 is kept. The
message is encoded in its MSH-18 character set, or in `defaultCharset`
when MSH-18 names an unknown one (with a `warning` event). Emits `send`
and `write`.

Inside a handler, answer a request with `req.send()` rather than this
method: for a message that came in a batch, `req.send()` puts the answer
into the reply batch, while this method sends it on its own.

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

`void`

#### Throws

Error when the socket is not connected or not writable. The
error is emitted as `error` too.

#### Example

```ts
server.on('connection', socket => socket.sendMessage(welcome));
```

***

### sendMessageWaitAck()

```ts
sendMessageWaitAck(message, options?): Promise<HL7Message<HL7Version>>;
```

Sends a message and waits for its response: the first received message
whose MSA-2 is this message's control ID (MSH-10), whatever its type: an
`ACK`, or an application response such as `ADR^A19` for a `QRY^A19`.
The response is reported as a `message` event too, and `isResponse()`
returns `true` for it.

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

`message`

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

Error at once when MSH-15 and MSH-16 are both `NE`, since no
acknowledgment will come.

#### Throws

Error `"Response timeout"` after `responseTimeout` milliseconds,
when it is set; `"Socket closed before response"`, or the socket's error,
when the socket closes or fails first. The promise rejects with it.

#### Example

```ts
server.on('connection', async socket => {
  socket.responseTimeout = 5000;
  const ack = await socket.sendMessageWaitAck(query);
});
```

***

### setKeepAlive()

```ts
setKeepAlive(enable?, initialDelay?): void;
```

Turns TCP keep-alive on or off, as `net.Socket.setKeepAlive()`, and
stores the values in the options.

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

Sets the largest frame, in bytes, the socket accepts.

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

The size in bytes; `0` for no limit.

</td>
</tr>
</tbody>
</table>

#### Returns

`void`
