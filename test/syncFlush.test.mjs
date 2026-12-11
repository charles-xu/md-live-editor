import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * `DocumentSyncController` timers go through `window.setTimeout`, because in
 * the webview that is the only scheduler the frame actually has. Node has no
 * `window`, so give the module the same shape it sees in production.
 */
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

/**
 * One document, two panes (rich view + raw source). The renderer debounces its
 * writes by up to 400 ms, so at any moment it may hold bytes that exist NOWHERE
 * else. Everything the host does on the document's behalf - closing either
 * pane, switching tabs, export - must first ask for those bytes and wait until
 * they are acknowledged.
 *
 * `flushForHost` is that ask. These tests pin the three properties that make it
 * safe:
 *   1. it answers immediately when nothing is held (a save must not wait 400 ms
 *      for nothing);
 *   2. it sends the held content right away instead of waiting for the debounce;
 *   3. it answers only AFTER the edit is acknowledged, never before.
 */
let DocumentSyncController;

test('setup', async () => {
  const mod = await import('../dist/test/syncController.js');
  DocumentSyncController = mod.DocumentSyncController;
  assert.equal(typeof DocumentSyncController, 'function');
});

function makeController(content) {
  const sent = [];
  const controller = new DocumentSyncController(
    'gen-1',
    () => content(),
    message => sent.push(message),
    () => {},
    () => sent.push({ type: 'save.ready' })
  );
  return { controller, sent };
}

test('没有未写回的内容时，flushForHost 立刻回调', () => {
  const { controller } = makeController(() => '# a\n');
  let called = 0;
  controller.flushForHost(() => {
    called += 1;
  });
  assert.equal(called, 1, '空闲时必须同步回调，不能等超时');
});

test('防抖窗口内的输入会被立即推出，并在确认之后才回调', () => {
  let content = '# a\n';
  const { controller, sent } = makeController(() => content);
  controller.markDirty();
  content = '# a\n\n新的一段\n';

  let flushed = false;
  controller.flushForHost(() => {
    flushed = true;
  });
  const edit = sent.find(message => message.type === 'edit');
  assert.ok(edit, `flushForHost 必须立刻推出编辑，实际 ${JSON.stringify(sent.map(m => m.type))}`);
  assert.equal(edit.content, '# a\n\n新的一段\n', '推出的必须是当前序列化结果');
  assert.equal(edit.editReason, 'save-policy', '这是保存路径，不是普通打字');
  assert.equal(flushed, false, '还没确认就回调 = 宿主会读到旧字节');

  controller.handleAck({ editId: edit.editId, accepted: true, documentVersion: 2 });
  assert.equal(flushed, true, '确认后必须回调，否则宿主的保存永远等下去');
});

test('两次 flushForHost 共用同一条管道，各自都会得到回应', () => {
  let content = '# a\n';
  const { controller, sent } = makeController(() => content);
  controller.markDirty();
  content = '# b\n';
  let first = 0;
  let second = 0;
  controller.flushForHost(() => {
    first += 1;
  });
  controller.flushForHost(() => {
    second += 1;
  });
  const edit = sent.find(message => message.type === 'edit');
  controller.handleAck({ editId: edit.editId, accepted: true, documentVersion: 2 });
  assert.equal(first, 1);
  assert.equal(second, 1, '第二个等待者不能被丢掉');
});

test('确认被拒绝时不把宿主卡死：等待者会被放行', async () => {
  let content = '# a\n';
  const { controller, sent } = makeController(() => content);
  controller.markDirty();
  content = '# b\n';

  let flushed = 0;
  controller.flushForHost(() => {
    flushed += 1;
  });
  // Each rejection schedules a retry (150 ms x attempt), so the acks have to
  // be spaced: a stale ack is ignored, and the retry budget is what eventually
  // gives up and releases the host's flush.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const edit = sent.filter(message => message.type === 'edit').at(-1);
    controller.handleAck({ editId: edit.editId, accepted: false, documentVersion: 1 });
    await new Promise(resolve => setTimeout(resolve, 150 * attempt + 40));
  }
  assert.equal(flushed, 1, `被拒后宿主也必须收到回调，实际 ${flushed}`);
});

/**
 * The renderer's own Ctrl+S path must keep working exactly as before: the host
 * saves only after the barrier drains. A regression here is the "typed the last
 * keystroke, hit Ctrl+S, file was one character short" bug.
 */
test('Ctrl+S 仍然等管道排空后才请求宿主保存', async () => {
  let content = '# a\n';
  const { controller, sent } = makeController(() => content);
  controller.markDirty();
  content = '# b\n';
  controller.requestSave();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(
    sent.some(message => message.type === 'save.ready'),
    false,
    '还有未确认的编辑时不该请求保存'
  );
  const edit = sent.find(message => message.type === 'edit');
  controller.handleAck({ editId: edit.editId, accepted: true, documentVersion: 2 });
  assert.ok(sent.some(message => message.type === 'save.ready'), '排空后必须请求保存');
});
