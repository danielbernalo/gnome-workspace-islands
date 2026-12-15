// Fakes mirror shell 51's AppSwitcher: icons, _items and _arrows are parallel arrays; arrows live outside _list.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const fakes = {};
globalThis.__wiFakes = fakes;

class InjectionManager {
    constructor() {
        this._saved = [];
    }

    overrideMethod(proto, name, factory) {
        const original = proto[name];
        this._saved.push([proto, name, original]);
        proto[name] = factory(original);
    }

    clear() {
        for (const [proto, name, original] of this._saved.reverse())
            proto[name] = original;
        this._saved = [];
    }
}

// Like St.BoxLayout: set_child_at_index moves an existing child.
class FakeList {
    constructor(children) {
        this.children = [...children];
    }

    set_child_at_index(child, index) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(index, 0, child);
    }
}

class AppSwitcherPopup {
    show(...args) {
        this.shown = args;
        return true;
    }
}

class WindowSwitcherPopup {
    _getWindowList() {
        return [];
    }
}

fakes['resource:///org/gnome/shell/extensions/extension.js'] = { InjectionManager };
fakes['resource:///org/gnome/shell/ui/altTab.js'] = { AppSwitcherPopup, WindowSwitcherPopup };

const AltTab = await import('../src/altTab.js');

const window = name => ({
    name,
    time: 0,
    get_user_time() {
        return this.time;
    },
});

// Most recently used first.
const useInOrder = (...windows) => windows.forEach((win, index) => {
    win.time = windows.length - index;
});

const settingsWith = value => ({ get_boolean: key => key === 'alt-tab-mru-order' && value });

// Shell order is a, b, c; each app has one window except b, which has two.
function buildPopup({ arrows = true } = {}) {
    const wins = { a: window('a'), b1: window('b1'), b2: window('b2'), c: window('c') };
    const icons = [
        { name: 'a', cachedWindows: [wins.a] },
        { name: 'b', cachedWindows: [wins.b1, wins.b2] },
        { name: 'c', cachedWindows: [wins.c] },
    ];
    const boxes = icons.map(icon => ({ name: `box-${icon.name}` }));
    const arrowActors = icons.map(icon => ({
        name: `arrow-${icon.name}`,
        visible: icon.cachedWindows.length > 1,
    }));

    const popup = new AppSwitcherPopup();
    popup._items = icons;
    popup._switcherList = {
        icons,
        _items: boxes,
        _list: new FakeList(boxes),
    };
    if (arrows)
        popup._switcherList._arrows = arrowActors;

    return { popup, wins, icons, boxes, arrowActors };
}

const names = list => list.map(entry => entry.name);

function install(value) {
    AltTab.patch({ settings: settingsWith(value) });
}

test('apps are sorted by most recent use', () => {
    const { popup, wins } = buildPopup();
    useInOrder(wins.c, wins.a, wins.b1, wins.b2);
    install(true);

    popup.show('backward', 'binding', 0);

    assert.deepEqual(names(popup._items), ['c', 'a', 'b']);
    assert.deepEqual(popup.shown, ['backward', 'binding', 0]);
    AltTab.unpatch();
});

test('icons, boxes, arrows and list children stay index-aligned', () => {
    const { popup, wins, boxes, arrowActors } = buildPopup();
    useInOrder(wins.b2, wins.c, wins.a, wins.b1);
    install(true);

    popup.show();

    const list = popup._switcherList;
    assert.deepEqual(names(popup._items), ['b', 'c', 'a']);
    assert.equal(list.icons, popup._items);
    assert.deepEqual(names(list._items), ['box-b', 'box-c', 'box-a']);
    assert.deepEqual(names(list._arrows), ['arrow-b', 'arrow-c', 'arrow-a']);
    assert.deepEqual(list._list.children, list._items);
    assert.equal(list._items.length, boxes.length);

    // The multi-window arrow follows its app; single-window arrows stay hidden.
    list._items.forEach((box, index) => {
        const icon = popup._items[index];
        assert.equal(box.name, `box-${icon.name}`);
        assert.equal(list._arrows[index].name, `arrow-${icon.name}`);
        assert.equal(list._arrows[index].visible, icon.cachedWindows.length > 1);
    });
    assert.equal(arrowActors.filter(arrow => arrow.visible).length, 1);
    AltTab.unpatch();
});

test('an app ranks by its most recently used window', () => {
    const { popup, wins } = buildPopup();
    useInOrder(wins.c, wins.b2, wins.a, wins.b1);
    install(true);

    popup.show();

    assert.deepEqual(names(popup._items), ['c', 'b', 'a']);
    AltTab.unpatch();
});

test('apps never used keep the shell order, last', () => {
    const { popup, wins } = buildPopup();
    useInOrder(wins.c);
    install(true);

    popup.show();

    assert.deepEqual(names(popup._items), ['c', 'a', 'b']);
    AltTab.unpatch();
});

test('with the setting off the shell order is left alone', () => {
    const { popup, wins } = buildPopup();
    useInOrder(wins.c, wins.b1, wins.a, wins.b2);
    install(false);

    popup.show();

    assert.deepEqual(names(popup._items), ['a', 'b', 'c']);
    assert.deepEqual(names(popup._switcherList._arrows), ['arrow-a', 'arrow-b', 'arrow-c']);
    AltTab.unpatch();
});

test('the setting is read live', () => {
    const { popup, wins } = buildPopup();
    useInOrder(wins.c, wins.b1, wins.a, wins.b2);
    let on = false;
    AltTab.patch({ settings: { get_boolean: () => on } });

    popup.show();
    assert.deepEqual(names(popup._items), ['a', 'b', 'c']);

    on = true;
    popup.show();
    assert.deepEqual(names(popup._items), ['c', 'b', 'a']);
    AltTab.unpatch();
});

test('a switcher without _arrows is left in the shell order', () => {
    const { popup, wins } = buildPopup({ arrows: false });
    useInOrder(wins.c, wins.b1, wins.a, wins.b2);
    install(true);

    assert.doesNotThrow(() => popup.show());

    assert.deepEqual(names(popup._items), ['a', 'b', 'c']);
    assert.deepEqual(names(popup._switcherList._items), ['box-a', 'box-b', 'box-c']);
    assert.deepEqual(names(popup._switcherList._list.children), ['box-a', 'box-b', 'box-c']);
    assert.equal(popup.shown.length, 0);
    AltTab.unpatch();
});

test('mismatched lengths are left in the shell order', () => {
    const { popup, wins } = buildPopup();
    popup._switcherList._arrows.pop();
    useInOrder(wins.c, wins.b1, wins.a, wins.b2);
    install(true);

    popup.show();

    assert.deepEqual(names(popup._items), ['a', 'b', 'c']);
    assert.deepEqual(names(popup._switcherList._items), ['box-a', 'box-b', 'box-c']);
    assert.deepEqual(names(popup._switcherList._arrows), ['arrow-a', 'arrow-b']);
    AltTab.unpatch();
});

test('unpatch restores both switchers', () => {
    const show = AppSwitcherPopup.prototype.show;
    const getWindowList = WindowSwitcherPopup.prototype._getWindowList;
    install(true);

    assert.notEqual(AppSwitcherPopup.prototype.show, show);
    AltTab.unpatch();

    assert.equal(AppSwitcherPopup.prototype.show, show);
    assert.equal(WindowSwitcherPopup.prototype._getWindowList, getWindowList);
});
