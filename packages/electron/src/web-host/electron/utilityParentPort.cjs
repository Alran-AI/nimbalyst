// Loaded with --require into processes started by the Alran host's utilityProcess.fork():
// gives them Electron's `process.parentPort` on top of Node's IPC channel.
'use strict';
const { EventEmitter } = require('node:events');
if (typeof process.send === 'function' && !process.parentPort) {
  const port = new EventEmitter();
  port.postMessage = (message) => process.send(message);
  process.on('message', (data) => port.emit('message', { data, ports: [] }));
  process.parentPort = port;
}
