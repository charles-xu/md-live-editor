import { test } from 'node:test';
import assert from 'node:assert/strict';


const { filterSlashItems, slashTrigger, SLASH_ITEMS } = await import('../dist/test/slashMenu.js');

test('空查询按声明顺序返回全部', () => {
  assert.deepEqual(filterSlashItems('').map(i => i.id), SLASH_ITEMS.map(i => i.id));
});

test('中文标签前缀优先', () => {
  assert.equal(filterSlashItems('标')[0].id, 'h1');
  assert.equal(filterSlashItems('表格')[0].id, 'table');
  assert.equal(filterSlashItems('任务')[0].id, 'taskList');
});

test('英文关键字与缩写', () => {
  assert.equal(filterSlashItems('h3')[0].id, 'h3');
  assert.equal(filterSlashItems('todo')[0].id, 'taskList');
  assert.equal(filterSlashItems('mermaid')[0].id, 'mermaid');
  assert.equal(filterSlashItems('code')[0].id, 'code');
});

test('无匹配返回空（菜单必须关闭）', () => {
  assert.deepEqual(filterSlashItems('zzzzz'), []);
});

test('触发条件：行首或空白后的 /', () => {
  assert.deepEqual(slashTrigger('/', { inCode: false, inMath: false }), { query: '', length: 1 });
  assert.deepEqual(slashTrigger('  /ta', { inCode: false, inMath: false }), { query: 'ta', length: 4 });
  assert.equal(slashTrigger('abc/', { inCode: false, inMath: false }), null);
  assert.equal(slashTrigger('a/b', { inCode: false, inMath: false }), null);
});

test('代码块与公式内不弹菜单', () => {
  assert.equal(slashTrigger('/', { inCode: true, inMath: false }), null);
  assert.equal(slashTrigger('/', { inCode: false, inMath: true }), null);
});

test('查询里出现空格或第二个 / 就退出', () => {
  assert.equal(slashTrigger('/ab c', { inCode: false, inMath: false }), null);
  assert.equal(slashTrigger('/a/b', { inCode: false, inMath: false }), null);
});

test('每个条目都有提示文本与可执行 run', () => {
  for (const item of SLASH_ITEMS) {
    assert.ok(item.hint.length > 0, item.id);
    assert.equal(typeof item.run, 'function', item.id);
    assert.ok(item.keywords.length >= 2, `${item.id} 关键字太少`);
  }
});
