import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FakeWindow } from './support/fakes.mjs';

// Just enough toolkit for a Slide to be built: actors that remember their children.
const inert = new Proxy(function () {}, {
    get: (_target, key) => (key === 'then' ? undefined : inert),
    apply: () => inert,
    construct: () => inert,
});
const lenient = members => new Proxy(members, { get: (t, key) => (key in t ? t[key] : inert) });

class FakeActor {
    constructor(...args) {
        this.children = [];
        this._init(...args);
    }

    _init() {}
    add_child(child) { this.children.push(child); }
    add_constraint() {}
    set_position() {}
    connect() { return 1; }
    get_text_direction() { return 1; }
    notify() {}
}

globalThis.__wiFakes = {
    'gi://GObject': {
        default: lenient({ registerClass: (meta, klass) => klass ?? meta }),
    },
    'gi://Clutter': { default: lenient({ Actor: FakeActor }) },
    'gi://St': {
        default: lenient({
            Widget: FakeActor,
            ThemeContext: { get_for_stage: () => ({ scale_factor: 1 }) },
        }),
    },
};

const slideModule = await import('../src/slide.js');

// Skips taking over the shell's SwipeTracker; tests hand in a fake tracker and controller.
class SlideController extends slideModule.SlideController {
    _takeOverTracker() {}
}

// Mutter treats a window as showing on its workspace unless it or an ancestor is minimized.
class ShownWindow extends FakeWindow {
    showing_on_its_workspace() {
        return !this.minimized;
    }
}

// `stack` is Mutter's stacking order, bottom first, as sort_windows_by_stacking reports it.
function installShell({ stack = [] } = {}) {
    const stage = {
        handlers: new Map(),
        nextId: 1,
        connect(signal, handler) {
            const id = this.nextId++;
            this.handlers.set(id, { signal, handler });
            return id;
        },
        disconnect(id) {
            this.handlers.delete(id);
        },
        emit(signal) {
            for (const { signal: name, handler } of [...this.handlers.values()]) {
                if (name === signal)
                    handler();
            }
        },
    };

    const shell = {
        stage,
        unredirect: 0,
        display: {
            bind_property() {},
            sort_windows_by_stacking(windows) {
                return [...windows].sort(
                    (a, b) => stack.indexOf(a) - stack.indexOf(b));
            },
        },
        compositor: {
            disable_unredirect() { shell.unredirect--; },
            enable_unredirect() { shell.unredirect++; },
        },
        workspace_manager: { layout_rows: 1 },
    };

    globalThis.stage = shell.stage;
    globalThis.display = shell.display;
    globalThis.compositor = shell.compositor;
    globalThis.workspace_manager = shell.workspace_manager;

    return shell;
}

function fakeState(groups, activeIndex = 0) {
    return {
        activeIndex,
        size: groups.length,
        indexOf: window => groups.findIndex(group => group.includes(window)),
    };
}

function fakeSlide(pages, position = 0) {
    return {
        progress: position,
        baseDistance: 100,
        indices: pages,
        transitionsRemoved: 0,
        eased: [],
        destroyed: false,
        remove_all_transitions() { this.transitionsRemoved++; },
        ease_property(property, value, params) {
            this.eased.push({ property, value, params });
        },
        destroy() { this.destroyed = true; },
        getSnapPoints() { return pages.map((_page, i) => i); },
        progressFor(index) { return pages.indexOf(index); },
        indexAt(progress) {
            const clamped = Math.min(Math.max(progress, 0), pages.length - 1);
            return pages[Math.round(clamped)];
        },
    };
}

// Like shell 51: disabling a SCROLLING tracker emits 'end'(0, cancelProgress) synchronously.
function fakeTracker(controller) {
    return {
        state: 'NONE',
        _enabled: true,
        enabledLog: [],
        confirmed: [],
        orientation: null,
        cancelProgress: 0,
        get enabled() { return this._enabled; },
        set enabled(value) {
            if (this._enabled === value)
                return;
            this._enabled = value;
            this.enabledLog.push(value);
            if (!value && this.state === 'SCROLLING') {
                controller._onEnd(this, 0, this.cancelProgress);
                this.state = 'NONE';
            }
        },
        confirmSwipe(distance, snapPoints, progress, cancelProgress) {
            this.confirmed.push({ distance, snapPoints, progress, cancelProgress });
            this.cancelProgress = cancelProgress;
            this.state = 'SCROLLING';
        },
        destroy() {},
    };
}

function fakeShellController() {
    return {
        begins: [],
        ends: [],
        _switchWorkspaceBegin(tracker, monitor) { this.begins.push(monitor); },
        _switchWorkspaceUpdate() {},
        _switchWorkspaceEnd(tracker, duration, endProgress) {
            this.ends.push({ duration, endProgress });
        },
    };
}

function setup({ states, stack } = {}) {
    const shell = installShell({ stack });
    const commits = [];
    const progress = [];

    const controller = new SlideController({
        settings: { get_boolean: () => true },
        getState: monitorIndex => states?.[monitorIndex] ?? null,
        onCommit: (state, index, info) => commits.push({ state, index, info }),
        onProgress: (state, value) => progress.push({ state, value }),
    });

    const tracker = fakeTracker(controller);
    const shellController = fakeShellController();
    controller._tracker = tracker;
    controller._controller = shellController;
    controller._shellTracker = { enabled: false };

    return { shell, controller, tracker, shellController, commits, progress };
}

function runningSlide(controller, state, pages, { revealed = [] } = {}) {
    const slide = fakeSlide(pages, pages.indexOf(state.activeIndex));
    controller._session = { state, slide, revealed, gesture: false };
    return slide;
}

test('page clones are stacked in window stacking order, bottom first', () => {
    const browser = new ShownWindow();
    const terminal = new ShownWindow();
    const editor = new ShownWindow();
    // Tracked browser, terminal, editor; the user has since raised the browser.
    installShell({ stack: [terminal, editor, browser] });

    const order = slideModule.cloneOrder([browser, terminal, editor]);

    assert.deepEqual(order, [terminal, editor, browser]);
});

test('page clones skip windows the user minimized, and keep every other', () => {
    const shown = new ShownWindow();
    const userMinimized = new ShownWindow({ minimized: true });
    const alsoShown = new ShownWindow();
    installShell({ stack: [shown, userMinimized, alsoShown] });

    const order = slideModule.cloneOrder([shown, userMinimized, alsoShown]);

    assert.deepEqual(order, [shown, alsoShown]);
    assert.equal(userMinimized.minimized, true, 'the window itself is untouched');
});

test('a swipe on another monitor does not adopt a running slide', () => {
    const stateA = fakeState([[], []], 0);
    const stateB = fakeState([[], []], 0);
    const { controller, tracker, shellController, commits } =
        setup({ states: { 1: stateA, 2: stateB } });
    const slide = runningSlide(controller, stateA, [0, 1]);

    controller._onBegin(tracker, 2);

    assert.equal(controller._session.state, stateA, 'A keeps its slide');
    assert.equal(slide.transitionsRemoved, 0, 'A still lands on its own');
    assert.equal(controller._session.gesture, false, 'A still gets its OSD');
    assert.equal(controller._claimed, false);
    assert.deepEqual(tracker.confirmed, [], 'B does not drive A');
    assert.deepEqual(shellController.begins, [2], 'declined back to the shell');
    assert.deepEqual(commits, []);
});

test('a swipe on the same monitor still adopts its running slide', () => {
    const stateA = fakeState([[], []], 0);
    const { controller, tracker, shellController } =
        setup({ states: { 1: stateA } });
    const slide = runningSlide(controller, stateA, [0, 1]);
    slide.progress = 0.4;

    controller._onBegin(tracker, 1);

    assert.equal(controller._session.slide, slide);
    assert.equal(slide.transitionsRemoved, 1);
    assert.equal(controller._session.gesture, true);
    assert.equal(controller._claimed, true);
    assert.deepEqual(tracker.confirmed, [{
        distance: 100, snapPoints: [0, 1], progress: 0.4, cancelProgress: 0,
    }]);
    assert.deepEqual(shellController.begins, []);
});

test('cancelling a claimed gesture resets the tracker without committing', () => {
    const outgoing = new ShownWindow();
    const incoming = new ShownWindow();
    const stateA = fakeState([[outgoing], [incoming]], 0);
    const { shell, controller, tracker, shellController, commits, progress } =
        setup({ states: { 1: stateA } });
    const slide = runningSlide(controller, stateA, [0, 1], { revealed: [incoming] });
    controller._onBegin(tracker, 1);
    assert.equal(tracker.state, 'SCROLLING');

    controller.cancel();

    assert.equal(tracker.state, 'NONE', 'the next swipe gets its begin');
    assert.equal(tracker.enabled, true);
    assert.deepEqual(tracker.enabledLog, [false, true]);
    assert.deepEqual(commits, [], 'the interrupt does not commit');
    assert.deepEqual(slide.eased, [], 'nor animate the dropped slide');
    assert.deepEqual(shellController.ends, [{ duration: 0, endProgress: 0 }],
        'its end falls through to the shell, which has nothing to end');
    assert.equal(controller._session, null);
    assert.equal(controller._claimed, false);
    assert.equal(slide.destroyed, true);
    assert.equal(shell.unredirect, 1);
    assert.deepEqual(progress, [{ state: stateA, value: null }]);
    assert.equal(incoming.minimized, true, 'the previewed page is put back');
    assert.equal(outgoing.minimized, false);
});

test('cancelling a keyboard slide leaves the tracker alone', () => {
    const incoming = new ShownWindow();
    const stateA = fakeState([[], [incoming]], 0);
    const { controller, tracker, commits, progress } =
        setup({ states: { 1: stateA } });
    const slide = runningSlide(controller, stateA, [0, 1], { revealed: [incoming] });

    controller.cancel();

    assert.deepEqual(tracker.enabledLog, []);
    assert.deepEqual(commits, []);
    assert.equal(controller._session, null);
    assert.equal(slide.destroyed, true);
    assert.deepEqual(progress, [{ state: stateA, value: null }]);
    assert.equal(incoming.minimized, true);
});

test('cancelling a gesture does not re-enable a tracker the shell disabled', () => {
    const stateA = fakeState([[], []], 0);
    const { controller, tracker, commits } = setup({ states: { 1: stateA } });
    runningSlide(controller, stateA, [0, 1]);
    controller._onBegin(tracker, 1);
    // What the shell's own animateSwitch() or overview handler does.
    tracker._enabled = false;
    tracker.state = 'NONE';

    controller.cancel();

    assert.equal(tracker.enabled, false);
    assert.deepEqual(tracker.enabledLog, []);
    assert.deepEqual(commits, []);
    assert.equal(controller._session, null);
});

test('a key focus change leaves a keyboard slide running', () => {
    const stateA = fakeState([[], []], 0);
    const { shell, controller, commits } = setup({ states: { 1: stateA } });
    const slide = runningSlide(controller, stateA, [0, 1]);

    shell.stage.emit('notify::key-focus');

    assert.equal(controller._session?.slide, slide);
    assert.equal(slide.destroyed, false);
    assert.deepEqual(commits, []);
});

test('the key focus watch is connected, and dropped on destroy()', () => {
    const { shell, controller } = setup();
    const watching = () => [...shell.stage.handlers.values()]
        .filter(({ signal }) => signal === 'notify::key-focus').length;

    assert.equal(watching(), 1);

    controller.destroy();

    assert.equal(watching(), 0);
});

function slidingTo(controller, state, pages, target, { revealed = [] } = {}) {
    const slide = fakeSlide(pages, pages.indexOf(state.activeIndex));
    controller._session = { state, slide, revealed, gesture: false, target };
    return slide;
}

test('a switch asked for mid-slide retargets it and lands there once', () => {
    const stateA = fakeState([[], [], []], 0);
    const { controller, commits } = setup({ states: { 1: stateA } });
    const slide = slidingTo(controller, stateA, [0, 1, 2], 1);

    const handled = controller.animateSwitch(stateA, 2, true);

    assert.equal(handled, true);
    assert.equal(controller.targetFor(stateA), 2);
    assert.equal(slide.eased.at(-1).value, 2, 'heads for the new page');
    assert.deepEqual(commits, [], 'nothing commits underneath the running slide');

    slide.eased.at(-1).params.onComplete();

    assert.deepEqual(commits.map(({ index }) => index), [2], 'one commit, on the last request');
    assert.equal(controller._session, null);
});

test('a retarget to a page the slide lacks rebuilds it with that page appended', () => {
    const stateA = fakeState([[], [], []], 0);
    const { controller } = setup({ states: { 1: stateA } });
    const slide = slidingTo(controller, stateA, [0, 1], 1);
    slide.progress = 0.4;
    const rebuilt = [];
    controller._build = (_state, pages) => {
        rebuilt.push(pages);
        return { slide: fakeSlide(pages), revealed: [] };
    };

    controller.animateSwitch(stateA, 2, true);

    assert.deepEqual(rebuilt, [[0, 1, 2]]);
    assert.equal(slide.destroyed, true);
    assert.equal(controller._session.slide.progress, 0.4, 'picks up where the old slide was');
    assert.equal(controller._session.slide.eased.at(-1).value, 2);
});

test('a retarget backwards puts the new page first and shifts the progress with it', () => {
    const stateA = fakeState([[], [], []], 2);
    const { controller } = setup({ states: { 1: stateA } });
    const slide = slidingTo(controller, stateA, [1, 2], 1);
    slide.progress = 0.75;
    controller._build = (_state, pages) => ({ slide: fakeSlide(pages), revealed: [] });

    controller.animateSwitch(stateA, 0, false);

    assert.deepEqual(controller._session.slide.indices, [0, 1, 2]);
    assert.equal(controller._session.slide.progress, 1.75);
});

test('a switch on another monitor completes the running slide before starting its own', () => {
    const stateA = fakeState([[], []], 0);
    const stateB = fakeState([[], []], 0);
    const { controller, commits } = setup({ states: { 1: stateA, 2: stateB } });
    const slide = slidingTo(controller, stateA, [0, 1], 1);
    controller._prepare = () => null;

    controller.animateSwitch(stateB, 1, true);

    assert.equal(slide.transitionsRemoved, 1);
    assert.deepEqual(commits.map(({ state, index }) => [state, index]), [[stateA, 1]]);
});

test('targetFor() is null with no slide, another monitor, or a swipe in hand', () => {
    const stateA = fakeState([[], []], 0);
    const stateB = fakeState([[], []], 0);
    const { controller } = setup({ states: { 1: stateA } });

    assert.equal(controller.targetFor(stateA), null);

    slidingTo(controller, stateA, [0, 1], 1);
    assert.equal(controller.targetFor(stateA), 1);
    assert.equal(controller.targetFor(stateB), null);

    controller._claimed = true;
    assert.equal(controller.targetFor(stateA), null);
});

test('settling leaves alone a window that left the monitor mid-slide', () => {
    const gone = new ShownWindow();
    const parked = new ShownWindow();
    const stateA = fakeState([[parked], [], []], 1);
    const { controller } = setup({ states: { 1: stateA } });

    controller._settle({ state: stateA, revealed: [gone, parked] }, 1);

    assert.equal(gone.minimized, false, 'no longer ours to park');
    assert.equal(parked.minimized, true);
});

test('a new slide has its fixed wallpaper page first, ahead of the sliding container', () => {
    installShell();
    const slide = new slideModule.Slide({ index: 1, width: 100, height: 100 }, [0, 1]);

    assert.equal(slide.children.length, 2);
    assert.equal(Array.isArray(slide.children[0]._clones), true, 'a page');
    assert.equal(slide.children[1], slide._container);
    assert.equal(slide._container.children.length, 2, 'the fixed page is not one of the sliding ones');
    assert.equal(slide.children[0] === slide._container.children[0], false);
});

test('a keyboard switch during a held swipe is swallowed, not queued or applied underneath', () => {
    const stateA = fakeState([[], [], []], 0);
    const { controller, commits } = setup({ states: { 1: stateA } });
    const slide = slidingTo(controller, stateA, [0, 1, 2], 1);
    controller._claimed = true;

    const handled = controller.animateSwitch(stateA, 2, true);

    assert.equal(handled, true, 'reported as handled so the caller does not commit');
    assert.deepEqual(slide.eased, []);
    assert.deepEqual(commits, []);
    assert.equal(controller._session.slide, slide);
});
