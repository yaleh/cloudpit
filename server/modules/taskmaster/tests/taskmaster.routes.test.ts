import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import express from 'express';

import { connectedClients } from '@/modules/websocket/index.js';

import { createTaskmasterRouter } from '../taskmaster.routes.js';

test('tasks route resolves project ids through the injected project adapter', async () => {
  const resolvedIds: string[] = [];
  const router = createTaskmasterRouter({
    fileSystem: {} as typeof import('node:fs'),
    fileSystemPromises: {} as typeof import('node:fs/promises'),
    spawnProcess: (() => { throw new Error('spawn should not run'); }) as unknown as
      Parameters<typeof createTaskmasterRouter>[0]['spawnProcess'],
    resolveProjectPathById: (projectId) => { resolvedIds.push(projectId); return null; },
    taskmasterService: {
      detectMcpServer: async () => ({
        hasMCPServer: false,
        reason: 'Not configured',
        hasConfig: false,
      }),
    },
  });
  const app = express().use('/api/taskmaster', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/taskmaster/tasks/project-1`);
    assert.equal(response.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.deepEqual(resolvedIds, ['project-1']);
});

test('MCP status route delegates detection to the injected TaskMaster service', async () => {
  let detectionCount = 0;
  const router = createTaskmasterRouter({
    fileSystem: {} as typeof import('node:fs'),
    fileSystemPromises: {} as typeof import('node:fs/promises'),
    spawnProcess: (() => { throw new Error('spawn should not run'); }) as unknown as
      Parameters<typeof createTaskmasterRouter>[0]['spawnProcess'],
    resolveProjectPathById: () => null,
    taskmasterService: {
      detectMcpServer: async () => {
        detectionCount += 1;
        return {
          hasMCPServer: true,
          isConfigured: true,
          hasApiKeys: false,
          scope: 'user',
          config: {
            command: 'npx',
            args: ['-y', 'task-master-ai'],
            url: null,
            envVars: [],
            type: 'stdio',
          },
        };
      },
    },
  });
  const app = express().use('/api/taskmaster', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/taskmaster/mcp-status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      hasMCPServer: true,
      isConfigured: true,
      hasApiKeys: false,
      scope: 'user',
      config: {
        command: 'npx',
        args: ['-y', 'task-master-ai'],
        url: null,
        envVars: [],
        type: 'stdio',
      },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  assert.equal(detectionCount, 1);
});

test('TaskMaster process errors use the endpoint failure response and settle once', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();

  const router = createTaskmasterRouter({
    fileSystem: { constants: { F_OK: 0 } } as typeof import('node:fs'),
    fileSystemPromises: {
      access: async () => { throw new Error('not initialized'); },
    } as unknown as typeof import('node:fs/promises'),
    spawnProcess: (() => {
      process.nextTick(() => {
        child.emit('error', new Error('spawn failed'));
        child.emit('close', 1);
      });
      return child;
    }) as unknown as Parameters<typeof createTaskmasterRouter>[0]['spawnProcess'],
    resolveProjectPathById: () => '/workspace/project',
    taskmasterService: {
      detectMcpServer: async () => ({
        hasMCPServer: false,
        reason: 'Not configured',
        hasConfig: false,
      }),
    },
  });
  const app = express().use('/api/taskmaster', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/taskmaster/init/project-1`, {
      method: 'POST',
    });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: 'Failed to initialize TaskMaster',
      message: 'spawn failed',
      code: null,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('TaskMaster mutation routes share one success/failure response shaper', async () => {
  type FakeChild = EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
  };

  const spawnedArgs: string[][] = [];
  const behaviors: Array<(child: FakeChild) => void> = [
    (child) => {
      child.stdout.emit('data', Buffer.from('status-output'));
      child.emit('close', 0);
    },
    (child) => {
      child.stdout.emit('data', Buffer.from('update-output'));
      child.emit('close', 0);
    },
    (child) => {
      child.stderr.emit('data', Buffer.from('status-error'));
      child.emit('close', 1);
    },
    (child) => {
      child.stderr.emit('data', Buffer.from('update-error'));
      child.emit('close', 1);
    },
  ];

  const router = createTaskmasterRouter({
    fileSystem: {} as typeof import('node:fs'),
    fileSystemPromises: {} as typeof import('node:fs/promises'),
    spawnProcess: ((_command: string, args: string[]) => {
      const child = new EventEmitter() as FakeChild;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      spawnedArgs.push(args);
      const behavior = behaviors[spawnedArgs.length - 1];
      process.nextTick(() => behavior(child));
      return child;
    }) as unknown as Parameters<typeof createTaskmasterRouter>[0]['spawnProcess'],
    resolveProjectPathById: () => '/workspace/project',
    taskmasterService: {
      detectMcpServer: async () => ({
        hasMCPServer: false,
        reason: 'Not configured',
        hasConfig: false,
      }),
    },
  });
  const app = express().use(express.json()).use('/api/taskmaster', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const chatClient = { readyState: 1, frames: [] as string[], send(data: string) { this.frames.push(data); } };
  connectedClients.add(chatClient as never);
  const address = server.address() as AddressInfo;
  const updateTask = (body: Record<string, string>) => fetch(
    `http://127.0.0.1:${address.port}/api/taskmaster/update-task/project-1/7`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  );

  try {
    // Both success arms go through the shared responder yet keep their own wording.
    const setStatusResponse = await updateTask({ status: 'done' });
    assert.equal(setStatusResponse.status, 200);
    const setStatusBody = await setStatusResponse.json() as Record<string, unknown>;
    assert.equal(setStatusBody.projectId, 'project-1');
    assert.equal(setStatusBody.projectPath, '/workspace/project');
    assert.equal(setStatusBody.taskId, '7');
    assert.equal(setStatusBody.message, 'Task status updated successfully');
    assert.equal(setStatusBody.output, 'status-output');
    assert.equal(typeof setStatusBody.timestamp, 'string');

    const updateResponse = await updateTask({ title: 'New title' });
    assert.equal(updateResponse.status, 200);
    const updateBody = await updateResponse.json() as Record<string, unknown>;
    assert.equal(updateBody.message, 'Task updated successfully');
    assert.equal(updateBody.output, 'update-output');

    // Both failure arms keep their own error label while sharing the 500 shape.
    const setStatusError = await updateTask({ status: 'done' });
    assert.equal(setStatusError.status, 500);
    assert.deepEqual(await setStatusError.json(), {
      error: 'Failed to update task status',
      message: 'status-error',
      code: 1,
    });

    const updateError = await updateTask({ title: 'New title' });
    assert.equal(updateError.status, 500);
    assert.deepEqual(await updateError.json(), {
      error: 'Failed to update task',
      message: 'update-error',
      code: 1,
    });

    assert.match(spawnedArgs[0].join(' '), /set-status/);
    assert.match(spawnedArgs[1].join(' '), /update-task/);
    assert.equal(chatClient.frames.length, 2);
    assert.equal(JSON.parse(chatClient.frames[0]).type, 'taskmaster-tasks-updated');
    assert.equal(JSON.parse(chatClient.frames[1]).type, 'taskmaster-tasks-updated');
  } finally {
    connectedClients.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('TaskMaster broadcasts reach only the tracked chat clients', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();

  const chatClient = { readyState: 1, frames: [] as string[], send(data: string) { this.frames.push(data); } };
  const closingClient = { readyState: 3, frames: [] as string[], send(data: string) { this.frames.push(data); } };

  const router = createTaskmasterRouter({
    fileSystem: { constants: { F_OK: 0 } } as typeof import('node:fs'),
    fileSystemPromises: {
      access: async () => { throw new Error('not initialized'); },
    } as unknown as typeof import('node:fs/promises'),
    spawnProcess: (() => {
      process.nextTick(() => child.emit('close', 0));
      return child;
    }) as unknown as Parameters<typeof createTaskmasterRouter>[0]['spawnProcess'],
    resolveProjectPathById: () => '/workspace/project',
    taskmasterService: {
      detectMcpServer: async () => ({
        hasMCPServer: false,
        reason: 'Not configured',
        hasConfig: false,
      }),
    },
  });
  const app = express().use('/api/taskmaster', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  connectedClients.add(chatClient as never);
  connectedClients.add(closingClient as never);
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/taskmaster/init/project-1`, {
      method: 'POST',
    });
    assert.equal(response.status, 200);

    assert.equal(chatClient.frames.length, 1);
    const frame = JSON.parse(chatClient.frames[0]) as Record<string, unknown>;
    assert.equal(frame.type, 'taskmaster-project-updated');
    assert.equal(frame.projectId, 'project-1');
    assert.equal(closingClient.frames.length, 0);
  } finally {
    connectedClients.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
