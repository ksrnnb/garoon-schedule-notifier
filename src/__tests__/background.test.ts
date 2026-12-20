/**
 * background.ts の tick() 統合テスト。
 *
 * background.ts は import 時に run() を呼び chrome.* リスナーを登録するため、
 * 各 test で chrome fake を install → vi.resetModules() → 動的 import の順で
 * 新鮮な module ロードを行う。GaroonAPI / 重い util は vi.mock で差し替える。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEvent } from '../../test/fixtures/events';
import { WAKE_THRESHOLD_MS } from '../common/util/sleep';

const STORAGE_KEY = 'grn.config';

const getScheduleEventsMock = vi.fn();

// GaroonAPI を network 呼び出しせずに mock。ErrorResponse は 401 path を
// 踏ませるために実物相当の最小実装を提供する。
vi.mock('../common/api', () => {
  class GaroonAPI {
    constructor(public _baseURL: string) {}
    getScheduleEvents = getScheduleEventsMock;
  }
  class ErrorResponse extends Error {
    constructor(private _status: number) {
      super('mock ErrorResponse');
    }
    status(): number {
      return this._status;
    }
  }
  return { GaroonAPI, ErrorResponse };
});

// background.ts は ../common から純粋関数 + 副作用ヘルパを importする。
// 純粋関数 (filterUpcomingEvents / pickEventsToNotify / mergeAndPruneNotifiedKeys
// / detectWake) は実物を残し、副作用持ち (notify / playChime / updateBadge /
// requireAuth / setError / clearError / initNotificationEvent) と i18n 系のみ
// 差し替える。
const notifyMock = vi.fn();
const playChimeMock = vi.fn().mockResolvedValue(undefined);
const updateBadgeMock = vi.fn().mockResolvedValue(undefined);
const requireAuthMock = vi.fn().mockResolvedValue(undefined);
const setErrorMock = vi.fn().mockResolvedValue(undefined);
const clearErrorMock = vi.fn().mockResolvedValue(undefined);
const initNotificationEventMock = vi.fn();

vi.mock('../common', async () => {
  const actual = await vi.importActual<typeof import('../common')>('../common');
  return {
    ...actual,
    notify: notifyMock,
    playChime: playChimeMock,
    updateBadge: updateBadgeMock,
    requireAuth: requireAuthMock,
    setError: setErrorMock,
    clearError: clearErrorMock,
    initNotificationEvent: initNotificationEventMock,
    t: (key: string) => key,
    timeString: (d: Date) => d.toISOString(),
  };
});

type ChromeListener<Args extends unknown[] = unknown[]> = (
  ...args: Args
) => unknown;

interface ChromeListenerSlot<Args extends unknown[] = unknown[]> {
  fn?: ChromeListener<Args>;
}

function installChrome(initial: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = { ...initial };
  const alarmSlot: ChromeListenerSlot = {};
  const startupSlot: ChromeListenerSlot = {};
  const installedSlot: ChromeListenerSlot = {};
  const saveSpy = vi.fn();

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get(cb: (items: Record<string, unknown>) => void) {
          cb({ ...state });
        },
        set(items: Record<string, unknown>, cb?: () => void) {
          Object.assign(state, items);
          saveSpy(items);
          cb?.();
        },
        remove(key: string, cb?: () => void) {
          delete state[key];
          cb?.();
        },
      },
    },
    alarms: {
      onAlarm: {
        addListener(fn: ChromeListener) {
          alarmSlot.fn = fn;
        },
      },
      // ensureWatchAlarm が get → 不在なら create を呼ぶ流れに変わったため、
      // 既存 alarm 無し相当の undefined を返す。
      get: vi.fn().mockResolvedValue(undefined),
      create: vi.fn(),
      clear: vi.fn().mockResolvedValue(true),
    },
    runtime: {
      onInstalled: {
        addListener(fn: ChromeListener) {
          installedSlot.fn = fn;
        },
      },
      onStartup: {
        addListener(fn: ChromeListener) {
          startupSlot.fn = fn;
        },
      },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      sendMessage: vi.fn(),
    },
    notifications: {
      onClicked: { addListener: vi.fn() },
      onShowSettings: { addListener: vi.fn() },
      create: vi.fn(),
      clear: vi.fn(),
    },
    action: {
      setIcon: vi.fn(),
      setBadgeText: vi.fn(),
      setBadgeBackgroundColor: vi.fn(),
    },
    tabs: { create: vi.fn() },
  });

  return { state, alarmSlot, startupSlot, installedSlot, saveSpy };
}

async function loadBackground(): Promise<typeof import('../background')> {
  vi.resetModules();
  return await import('../background');
}

// store fixture: STORAGE_KEY 配下に Store を流し込む helper
function seedStore(
  state: Record<string, unknown>,
  partial: Record<string, unknown>,
) {
  state[STORAGE_KEY] = {
    baseURL: 'https://example.cybozu.com/g/',
    refreshInMinutes: 1,
    notifyMinutesBefore: 10,
    notifyMinutesBeforeList: [10],
    playsSound: true,
    soundVolume: 0.6,
    notifiedKeys: [],
    ...partial,
  };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  getScheduleEventsMock.mockReset();
  getScheduleEventsMock.mockResolvedValue({ events: [] });
  notifyMock.mockReset();
  playChimeMock.mockReset();
  playChimeMock.mockResolvedValue(undefined);
  updateBadgeMock.mockReset();
  updateBadgeMock.mockResolvedValue(undefined);
  requireAuthMock.mockReset();
  requireAuthMock.mockResolvedValue(undefined);
  setErrorMock.mockReset();
  setErrorMock.mockResolvedValue(undefined);
  clearErrorMock.mockReset();
  clearErrorMock.mockResolvedValue(undefined);
  initNotificationEventMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('background module load', () => {
  it('does not call update() (== GaroonAPI.getScheduleEvents) on module load', async () => {
    installChrome();
    await loadBackground();
    expect(getScheduleEventsMock).not.toHaveBeenCalled();
  });

  it('registers alarm + onStartup listeners', async () => {
    const { alarmSlot, startupSlot } = installChrome();
    await loadBackground();
    expect(alarmSlot.fn).toBeTypeOf('function');
    expect(startupSlot.fn).toBeTypeOf('function');
  });
});

describe('tick()', () => {
  it('skips update() when refreshInMinutes gate not satisfied and not waking', async () => {
    const ctx = installChrome();
    const now = Date.now();
    seedStore(ctx.state, {
      refreshInMinutes: 1000,
      lastUpdate: now, // 直近で更新済み
      lastAlarmPingedAt: now - 30_000, // スリープ復帰でもない
    });
    const bg = await loadBackground();
    await bg.tick();
    expect(getScheduleEventsMock).not.toHaveBeenCalled();
  });

  it('forces update() when detectWake fires regardless of refreshInMinutes gate', async () => {
    const ctx = installChrome();
    const now = Date.now();
    seedStore(ctx.state, {
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - WAKE_THRESHOLD_MS - 60_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    expect(getScheduleEventsMock).toHaveBeenCalledTimes(1);
  });

  it('runs notifyEvents() + updateBadge() even when update() throws', async () => {
    const ctx = installChrome();
    seedStore(ctx.state, {});
    getScheduleEventsMock.mockRejectedValue(new Error('network down'));
    const bg = await loadBackground();
    await bg.tick();
    expect(updateBadgeMock).toHaveBeenCalledTimes(1);
  });

  it('saves lastAlarmPingedAt after update() and before notifyEvents()', async () => {
    const ctx = installChrome();
    const now = Date.now();
    seedStore(ctx.state, {
      refreshInMinutes: 1,
      lastUpdate: 0, // gate 通過 → update が走る
    });
    const bg = await loadBackground();
    await bg.tick();

    // saveSpy は chrome.storage.local.set への引数を記録している。
    // 各 set 呼び出しは { [STORAGE_KEY]: merged Store } の形なので、
    // STORAGE_KEY を取り出した snapshot 列で順序を判定する。
    const snaps = ctx.saveSpy.mock.calls.map(
      c =>
        (c[0] as Record<string, unknown>)[STORAGE_KEY] as Record<
          string,
          unknown
        >,
    );
    // update() が events → lastUpdate を save し、tick() がその後 lastAlarmPingedAt を save する
    const lastUpdateIdx = snaps.findIndex(
      s => typeof s.lastUpdate === 'number' && s.lastUpdate > 0,
    );
    const pingIdx = snaps.findIndex(
      s => typeof s.lastAlarmPingedAt === 'number',
    );
    expect(lastUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(pingIdx).toBeGreaterThan(lastUpdateIdx);
    expect(snaps[pingIdx].lastAlarmPingedAt).toBeGreaterThanOrEqual(now);
  });

  it('still saves lastAlarmPingedAt when update() inner catch is taken', async () => {
    const ctx = installChrome();
    seedStore(ctx.state, {});
    getScheduleEventsMock.mockRejectedValue(new Error('boom'));
    const bg = await loadBackground();
    await bg.tick();
    const snaps = ctx.saveSpy.mock.calls.map(
      c =>
        (c[0] as Record<string, unknown>)[STORAGE_KEY] as Record<
          string,
          unknown
        >,
    );
    expect(snaps.some(s => typeof s.lastAlarmPingedAt === 'number')).toBe(true);
  });

  it('does not save notifiedKeys when notifyEvents() returns undefined (no picks, no prune)', async () => {
    const ctx = installChrome();
    seedStore(ctx.state, {
      events: [], // pick=0, prune 差分なし
      notifiedKeys: [],
    });
    const bg = await loadBackground();
    await bg.tick();
    const snaps = ctx.saveSpy.mock.calls.map(
      c =>
        (c[0] as Record<string, unknown>)[STORAGE_KEY] as Record<
          string,
          unknown
        >,
    );
    // どの snapshot でも notifiedKeys は [] のまま (新規キーが書き込まれていない)
    expect(
      snaps.every(
        s =>
          Array.isArray(s.notifiedKeys) &&
          (s.notifiedKeys as unknown[]).length === 0,
      ),
    ).toBe(true);
  });

  it('saves notifiedKeys when picks fire', async () => {
    const ctx = installChrome();
    const now = Date.now();
    const start = new Date(now + 10 * 60_000);
    const ev = buildEvent({ id: 'fire', start });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [10],
      notifiedKeys: [],
      refreshInMinutes: 1000, // update をスキップして notify のみ走らせる
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    const snaps = ctx.saveSpy.mock.calls.map(
      c =>
        (c[0] as Record<string, unknown>)[STORAGE_KEY] as Record<
          string,
          unknown
        >,
    );
    const expectedKey = `fire:${start.getTime()}:10`;
    expect(
      snaps.some(
        s =>
          Array.isArray(s.notifiedKeys) &&
          (s.notifiedKeys as unknown[]).length === 1 &&
          (s.notifiedKeys as string[])[0] === expectedKey,
      ),
    ).toBe(true);
  });

  it('plays chime only for the first event when multiple notifications fire in one tick', async () => {
    const ctx = installChrome();
    const now = Date.now();
    const start = new Date(now + 10 * 60_000);
    const a = buildEvent({ id: 'a', start });
    const b = buildEvent({ id: 'b', start });
    seedStore(ctx.state, {
      events: [a, b],
      notifyMinutesBeforeList: [10],
      notifiedKeys: [],
      playsSound: true,
      soundVolume: 0.6,
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();

    expect(notifyMock).toHaveBeenCalledTimes(2);
    expect(playChimeMock).toHaveBeenCalledTimes(1);
    expect(playChimeMock).toHaveBeenCalledWith(0.6);
  });

  it('onStartup listener triggers tick() (= calls updateBadge)', async () => {
    const ctx = installChrome();
    seedStore(ctx.state, {});
    const { startupSlot } = ctx;
    await loadBackground();
    expect(startupSlot.fn).toBeTypeOf('function');
    await startupSlot.fn!();
    expect(updateBadgeMock).toHaveBeenCalled();
  });

  it('passes a deterministic notification id (grn:event:<key>) to notify()', async () => {
    const ctx = installChrome();
    const now = Date.now();
    const start = new Date(now + 10 * 60_000);
    const ev = buildEvent({ id: 'detid', start });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [10],
      notifiedKeys: [],
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    // notify(options, url, notificationId) の第 3 引数を検証
    expect(notifyMock).toHaveBeenCalledTimes(1);
    const args = notifyMock.mock.calls[0];
    expect(args[2]).toBe(`grn:event:detid:${start.getTime()}:10`);
  });

  it('notifies a 0-minute offset at start time', async () => {
    const ctx = installChrome();
    const now = Date.now();
    const start = new Date(now);
    const ev = buildEvent({ id: 'zero', start });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [0],
      notifiedKeys: [],
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    expect(notifyMock).toHaveBeenCalledTimes(1);
    const [options, , id] = notifyMock.mock.calls[0];
    expect(options.title.startsWith('notify_title_prefix')).toBe(true);
    expect(id).toBe(`grn:event:zero:${start.getTime()}:0`);
  });
});

describe('schedulePreciseAlarm', () => {
  it('creates a precise alarm at the next deadline within lookahead', async () => {
    const ctx = installChrome();
    const now = Date.now();
    // event start in 4min, offset=1 → deadline +3min (within 5min lookahead)
    const start = new Date(now + 4 * 60_000);
    const ev = buildEvent({ id: 'precise-target', start });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [1],
      notifiedKeys: [],
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    const createMock = chrome.alarms.create as ReturnType<typeof vi.fn>;
    // ensureWatchAlarm + schedulePreciseAlarm の 2 回呼ばれる
    const preciseCall = createMock.mock.calls.find(
      c => c[0] === 'preciseNotify',
    );
    expect(preciseCall).toBeDefined();
    expect(preciseCall![1]).toEqual({ when: start.getTime() - 1 * 60_000 });
  });

  it('clears the precise alarm when no upcoming deadline is in lookahead', async () => {
    const ctx = installChrome();
    const now = Date.now();
    // event 30min ahead with offset=1 → deadline 29min away → outside lookahead
    const ev = buildEvent({
      id: 'too-far',
      start: new Date(now + 30 * 60_000),
    });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [1],
      notifiedKeys: [],
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    await bg.tick();
    expect(chrome.alarms.clear).toHaveBeenCalledWith('preciseNotify');
  });

  it('routes precise alarm fire to tick({ forceUpdate: true }) (= API refresh even when not stale)', async () => {
    const ctx = installChrome();
    const now = Date.now();
    seedStore(ctx.state, {
      refreshInMinutes: 1000,
      lastUpdate: now, // freshly updated → 通常 tick なら update() を skip
      lastAlarmPingedAt: now - 30_000,
    });
    const { alarmSlot } = ctx;
    await loadBackground();
    // precise alarm 発火相当
    await alarmSlot.fn!({ name: 'preciseNotify' });
    expect(getScheduleEventsMock).toHaveBeenCalledTimes(1);
  });

  it('does not force update when periodic alarm fires (= respects refreshInMinutes gate)', async () => {
    const ctx = installChrome();
    const now = Date.now();
    seedStore(ctx.state, {
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const { alarmSlot } = ctx;
    await loadBackground();
    // periodic alarm 発火 (= forceUpdate なし)
    await alarmSlot.fn!({ name: 'watchNotification' });
    expect(getScheduleEventsMock).not.toHaveBeenCalled();
  });
});

describe('updateScheduleEvents retry', () => {
  // ここのテストは fake timer で backoff を即時消化する。
  async function fastForwardRetries(promise: Promise<unknown>) {
    // 各 retry の setTimeout 直後に await チェーンが進むよう、
    // タイマー進行と microtask drain を交互に回す。
    for (let i = 0; i < 5; i++) {
      await vi.runAllTimersAsync();
    }
    return promise;
  }

  it('retries a 401 response and clears the error when a later attempt succeeds', async () => {
    vi.useFakeTimers();
    try {
      const ctx = installChrome();
      seedStore(ctx.state, { lastUpdate: 0 }); // gate 通過 → update が走る
      const { ErrorResponse } = await import('../common/api');
      // ErrorResponse はテスト側で `class ErrorResponse extends Error {
      // constructor(status: number) }` として mock しているため、本物の型
      // (Response を取る) とは食い違う。as unknown as Response で握り潰す。
      getScheduleEventsMock
        .mockRejectedValueOnce(new ErrorResponse(401 as unknown as Response))
        .mockResolvedValueOnce({ events: [] });

      const bg = await loadBackground();
      const p = bg.tick();
      await fastForwardRetries(p);

      expect(getScheduleEventsMock).toHaveBeenCalledTimes(2);
      expect(requireAuthMock).not.toHaveBeenCalled();
      expect(clearErrorMock).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a TypeError("Failed to fetch") and recovers on a later attempt', async () => {
    vi.useFakeTimers();
    try {
      const ctx = installChrome();
      seedStore(ctx.state, { lastUpdate: 0 });
      getScheduleEventsMock
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({ events: [] });

      const bg = await loadBackground();
      const p = bg.tick();
      await fastForwardRetries(p);

      expect(getScheduleEventsMock).toHaveBeenCalledTimes(2);
      expect(clearErrorMock).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('calls requireAuth only after exhausting retries on persistent 401', async () => {
    vi.useFakeTimers();
    try {
      const ctx = installChrome();
      seedStore(ctx.state, { lastUpdate: 0 });
      const { ErrorResponse } = await import('../common/api');
      getScheduleEventsMock.mockRejectedValue(
        new ErrorResponse(401 as unknown as Response),
      );

      const bg = await loadBackground();
      const p = bg.tick();
      await fastForwardRetries(p);

      // RETRY_DELAYS_MS.length + 1 = 3 attempts
      expect(getScheduleEventsMock).toHaveBeenCalledTimes(3);
      expect(requireAuthMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // cloud Garoon の実環境ではセッション期限切れで 403 が返るのが主。
  // 401 と同じく retry → requireAuth に進む経路に乗っていることを確認する
  // (e3bf124 + 後続修正以前は 403 が完全に握り潰されていた)。
  it('calls requireAuth only after exhausting retries on persistent 403', async () => {
    vi.useFakeTimers();
    try {
      const ctx = installChrome();
      seedStore(ctx.state, { lastUpdate: 0 });
      const { ErrorResponse } = await import('../common/api');
      getScheduleEventsMock.mockRejectedValue(
        new ErrorResponse(403 as unknown as Response),
      );

      const bg = await loadBackground();
      const p = bg.tick();
      await fastForwardRetries(p);

      expect(getScheduleEventsMock).toHaveBeenCalledTimes(3);
      expect(requireAuthMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry non-transient errors (e.g. 500)', async () => {
    const ctx = installChrome();
    seedStore(ctx.state, { lastUpdate: 0 });
    const { ErrorResponse } = await import('../common/api');
    getScheduleEventsMock.mockRejectedValue(
      new ErrorResponse(500 as unknown as Response),
    );

    const bg = await loadBackground();
    await bg.tick();

    expect(getScheduleEventsMock).toHaveBeenCalledTimes(1);
    expect(requireAuthMock).not.toHaveBeenCalled();
  });
});

describe('tick() concurrency', () => {
  it('coalesces overlapping calls into a single in-flight Promise (notifyEvents runs once)', async () => {
    const ctx = installChrome();
    const now = Date.now();
    const start = new Date(now + 10 * 60_000);
    const ev = buildEvent({ id: 'lock', start });
    seedStore(ctx.state, {
      events: [ev],
      notifyMinutesBeforeList: [10],
      notifiedKeys: [],
      refreshInMinutes: 1000,
      lastUpdate: now,
      lastAlarmPingedAt: now - 30_000,
    });
    const bg = await loadBackground();
    // 2 つの tick を await せず同時に呼ぶ → 後発は in-flight Promise を返すだけ
    const p1 = bg.tick();
    const p2 = bg.tick({ forceUpdate: true });
    expect(p1).toBe(p2);
    await Promise.all([p1, p2]);
    // notify は 1 回しか呼ばれない (同じ pick が二重発火しない)
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });
});
