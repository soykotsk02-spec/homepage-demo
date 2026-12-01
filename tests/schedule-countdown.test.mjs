import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../schedule-countdown.js', import.meta.url), 'utf8');

function mount(time, count = 2, fetchPublic = null, BroadcastChannel) {
  let now = Date.parse(time);
  let nextId = 0;
  const intervals = new Map();
  const listeners = {};
  const cards = Array.from({ length: count }, () => {
    const value = { textContent: '', setAttribute(name, text) { this[name] = text; }, removeAttribute(name) { delete this[name]; } };
    const planned = { textContent: '' };
    return { dataset: { agentCountdown: fetchPublic ? 'public' : 'owner' }, value, planned,
      querySelector: key => key === '[data-countdown-value]' ? value : planned };
  });
  const document = { hidden: false, querySelectorAll: () => cards,
    addEventListener(name, callback) { listeners[name] = callback; } };
  const window = { setInterval(callback) { intervals.set(++nextId, callback); return nextId; },
    clearInterval(id) { intervals.delete(id); },
    addEventListener(name, callback) { listeners[name] = callback; } };
  class Clock extends Date { static now() { return now; } }
  vm.runInNewContext(source, { document, window, Date: Clock, Intl, fetch: fetchPublic, BroadcastChannel });
  return { cards, intervals, document, listeners,
    plan(detail) { listeners['owner-schedule-updated']({ detail }); },
    schedule(time, nextRunTime, mode = 'daily') {
      this.plan({ status: 'applied', time, nextRunTime, mode, onceAt: mode === 'once' ? nextRunTime : null });
    },
    time(value) { now = Date.parse(value); },
    tick() { for (const callback of intervals.values()) callback(); } };
}

test('targets 09:00 Beijing across the UTC date boundary', () => {
  const ui = mount('2026-09-26T23:30:00+08:00');
  ui.schedule('09:00');
  assert.equal(ui.cards[0].value.textContent, '09:30:00');
  assert.match(ui.cards[0].planned.textContent, /9月27日.*09:00.*北京时间/);
  assert.equal(ui.cards[1].value.textContent, ui.cards[0].value.textContent);
});

test('at 09:00 advances to the following day without claiming delivery', () => {
  const ui = mount('2026-09-30T08:59:59+08:00');
  ui.schedule('09:00');
  assert.equal(ui.cards[0].value.textContent, '00:00:01');
  ui.time('2026-09-30T09:00:00+08:00');
  ui.tick();
  assert.equal(ui.cards[0].value.textContent, '24:00:00');
  assert.match(ui.cards[0].planned.textContent, /下次计划：10月1日/);
});

test('tab resume recomputes elapsed days and does not duplicate timers', () => {
  const ui = mount('2026-09-27T08:00:00+08:00');
  ui.schedule('09:00');
  ui.document.hidden = true;
  ui.listeners.visibilitychange();
  assert.equal(ui.intervals.size, 0);
  ui.time('2026-10-02T08:50:00+08:00');
  ui.document.hidden = false;
  ui.listeners.visibilitychange();
  ui.listeners.pageshow();
  assert.equal(ui.intervals.size, 1);
  assert.equal(ui.cards[0].value.textContent, '00:10:00');
  assert.match(ui.cards[0].value['aria-label'], /0 小时 10 分 0 秒/);
  ui.listeners.pagehide();
  assert.equal(ui.intervals.size, 0);
});

test('pages without a schedule do not start a timer', () => {
  assert.equal(mount('2026-09-27T08:00:00+08:00', 0).intervals.size, 0);
});

test('uses the confirmed custom time across midnight, and clears the clock on sign-out', () => {
  const ui = mount('2026-12-01T23:59:00+08:00', 1);
  assert.equal(ui.cards[0].value.textContent, '待同步');
  ui.schedule('00:02', '2026-12-02T00:02:00+08:00');
  assert.equal(ui.cards[0].value.textContent, '00:03:00');
  assert.match(ui.cards[0].planned.textContent, /12月2日.*00:02/);
  ui.schedule(null);
  assert.equal(ui.cards[0].value.textContent, '待同步');
});

test('confirmed pause clears the countdown and resume uses the newly agreed time', () => {
  const ui = mount('2026-12-01T23:59:00+08:00', 1);
  ui.schedule('00:01', null, 'daily');
  assert.equal(ui.cards[0].value.textContent, '00:02:00');
  ui.schedule('00:01', null, 'off');
  ui.time('2026-12-02T00:01:00+08:00');
  ui.tick();
  assert.equal(ui.cards[0].value.textContent, '已关闭');
  assert.equal(ui.cards[0].value['aria-label'], undefined);
  assert.equal(ui.cards[0].planned.textContent, '暂无下次自动运行');
  ui.schedule('00:08', '2026-12-02T00:08:00+08:00', 'daily');
  assert.equal(ui.cards[0].value.textContent, '00:07:00');
});

test('public page refreshes confirmed enable and pause without triggering work', async () => {
  let mode = 'off';
  const requests = [];
  const fetchPublic = async (url, options) => {
    requests.push([url, options.method ?? 'GET']);
    return { ok: true, json: async () => ({ mode, time: '08:01', timezone: 'Asia/Shanghai' }) };
  };
  const ui = mount('2026-12-01T07:59:00+08:00', 1, fetchPublic);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.cards[0].value.textContent, '已关闭');
  mode = 'daily';
  ui.time('2026-12-01T08:00:00+08:00');
  ui.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.cards[0].value.textContent, '00:01:00');
  assert.deepEqual(requests, Array(2).fill(['/api/agent?action=public-schedule', 'GET']));
});

test('a one-time plan stops at its scheduled date, including after reopening the page a day later', () => {
  const ui = mount('2026-12-01T23:59:00+08:00', 1);
  ui.schedule('00:02', '2026-12-02T00:02:00+08:00', 'once');
  assert.equal(ui.cards[0].value.textContent, '00:03:00');
  ui.time('2026-12-02T00:02:00+08:00');
  ui.tick();
  assert.equal(ui.cards[0].value.textContent, '已到计划时间');
  ui.time('2026-12-03T00:01:00+08:00');
  ui.listeners.pageshow();
  assert.equal(ui.cards[0].value.textContent, '已到计划时间');
  ui.schedule('00:02', null, 'off');
  assert.equal(ui.cards[0].value.textContent, '已关闭');
});

test('closed to daily immediately counts the chosen time during editing, saving and registration', () => {
  const ui = mount('2026-12-01T18:05:00+08:00');
  ui.schedule('09:40', null, 'off');
  for (const [status, label] of [['draft', /尚未保存/], ['saving', /正在保存/],
    ['pending', /等待电脑同步/], ['error', /电脑同步失败/], ['applied', /北京时间$/]]) {
    ui.plan({ mode: 'daily', time: '18:10', status,
      appliedMode: 'off', appliedTime: '09:40', nextRunTime: null });
    assert.equal(ui.cards[0].value.textContent, '00:05:00');
    assert.match(ui.cards[0].planned.textContent, label);
  }
  ui.plan({ mode: 'once', time: '00:02', status: 'draft', onceAt: null });
  assert.equal(ui.cards[0].value.textContent, '05:57:00');
  for (const status of ['saving', 'pending', 'error']) {
    ui.plan({ mode: 'off', status, appliedMode: 'daily', appliedTime: '09:40' });
    assert.equal(ui.cards[0].value.textContent, status === 'saving' ? '正在关闭' : '停止待确认');
  }
  ui.plan({ mode: 'off', status: 'applied' });
  assert.equal(ui.cards[0].value.textContent, '已关闭');
  ui.plan(null);
  assert.equal(ui.cards[0].value.textContent, '待同步');
});

test('only committed owner changes trigger a public reread; older requests and failures cannot erase it', async () => {
  const channels = [];
  class Channel {
    constructor() { channels.push(this); }
    postMessage(data) { for (const peer of channels) if (peer !== this) peer.onmessage?.({ data }); }
  }
  const reads = [];
  const homepage = mount('2026-12-01T19:10:00+08:00', 1, () =>
    new Promise(resolve => reads.push(resolve)), Channel);
  const owner = mount('2026-12-01T19:10:00+08:00', 1, null, Channel);
  owner.plan({ mode: 'daily', time: '19:30', status: 'draft' });
  assert.equal(reads.length, 1);
  owner.listeners['owner-schedule-saved']();
  assert.equal(reads.length, 2);
  const reply = async (index, values) => {
    reads[index]({ ok: true, json: async () => ({ timezone: 'Asia/Shanghai', ...values }) });
    await new Promise(resolve => setImmediate(resolve));
  };
  const saved = { revision: 4, requested: { mode: 'daily', time: '19:30' }, mode: 'off', time: '19:50', status: 'pending' };
  await reply(1, saved);
  const { value, planned } = homepage.cards[0];
  assert.equal(value.textContent, '00:20:00');
  assert.match(planned.textContent, /等待电脑同步/);
  await reply(0, { revision: 3, mode: 'off', time: '19:50', status: 'applied' });
  assert.equal(value.textContent, '00:20:00');
  homepage.listeners.focus();
  reads[2]({ ok: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(value.textContent, '00:20:00');
  assert.match(planned.textContent, /显示上次计划/);
  homepage.time('2026-12-01T19:10:15+08:00');
  homepage.tick();
  await reply(3, { ...saved, status: 'applied', nextRunTime: '2026-12-01T19:30:00+08:00' });
  assert.equal(value.textContent, '00:19:45');
  assert.doesNotMatch(planned.textContent, /等待电脑同步|显示上次计划/);
});
