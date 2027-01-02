import test from 'node:test';
import assert from 'node:assert/strict';
import { readAccountData } from '../client/src/common/accountData.ts';

function fixture(record) {
  const disk = new Map(Object.entries(record));
  const writes = [];
  return { disk, writes, load: key => disk.get(key), save(key, raw) {
    disk.set(key, raw);
    writes.push(key);
  }};
}

test('old single login and per-world accounts are scrubbed independently and once', () => {
  const store = fixture({
    _mu_key: JSON.stringify({ username: 'hero', password: 'old', sound: true }),
    mu_accounts: JSON.stringify({
      a: { username: 'elf', password: 'one' },
      b: { activeId: '2', accounts: [
        { id: '1', username: 'first', password: 'plain' },
        { id: '2', username: 'second', password: 'secret' },
      ]},
    }),
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(readAccountData(store, '_mu_key'), { username: 'hero', sound: true });
    assert.deepEqual(readAccountData(store, 'mu_accounts'), {
      a: { username: 'elf' },
      b: { activeId: '2', accounts: [
        { id: '1', username: 'first' },
        { id: '2', username: 'second' },
      ]},
    });
  }
  assert.deepEqual(store.writes, ['_mu_key','mu_accounts']);
  for (const raw of store.disk.values()) assert.doesNotMatch(raw, /password|secret|plain/);
});

test('profile named password survives, including an escaped field name inside it', () => {
  const store = fixture({ book: '{"password":{"username":"test","pass\\u0077ord":"secret"}}' });
  assert.deepEqual(readAccountData(store, 'book'), {password: {username:'test'}});
  assert.equal(store.disk.get('book'), '{"password":{"username":"test"}}');
});

test('missing, malformed or unavailable profile data never restores an account', () => {
  const store = fixture({ bad: '{', none: 'null', list: '[]', text: '"test"' });
  for (const key of ['bad', 'none', 'list', 'text', 'missing']) {
    assert.equal(readAccountData(store, key), null);
  }
  assert.equal(store.writes.length, 0);
});
