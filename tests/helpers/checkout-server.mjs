import http from 'node:http';
import { parentPort } from 'node:worker_threads';
import { handleRequest } from '../../server.js';

const server = http.createServer(handleRequest);
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
