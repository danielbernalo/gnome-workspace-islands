// AppSwitcher is module-private and left unfiltered (outside un-minimizes are followed); only its order changes.

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';

import { isHiddenByUs } from './visibility.js';

let injector = null;
let extensionSettings = null;

export function patch({ settings }) {
    extensionSettings = settings;

    injector = new InjectionManager();

    patchWindowSwitcher();
    patchAppSwitcher();
}

export function unpatch() {
    injector?.clear();
    injector = null;
    extensionSettings = null;
}

function patchWindowSwitcher() {
    const proto = AltTab.WindowSwitcherPopup?.prototype;

    if (!proto || typeof proto._getWindowList !== 'function') {
        console.warn('workspace-islands: WindowSwitcherPopup._getWindowList not ' +
            'found — Alt+Tab will list windows from inactive workspaces');
        return;
    }

    injector.overrideMethod(proto, '_getWindowList', originalMethod => {
        return function (...args) {
            const windows = originalMethod.call(this, ...args);
            return windows.filter(window => !isHiddenByUs(window));
        };
    });
}

// The app switcher is built inside AppSwitcherPopup's constructor, so its items are re-ordered once built.
function patchAppSwitcher() {
    const proto = AltTab.AppSwitcherPopup?.prototype;

    if (!proto || typeof proto.show !== 'function') {
        console.warn('workspace-islands: AppSwitcherPopup.show not found — ' +
            'Alt+Tab will list apps from inactive workspaces behind visible ones');
        return;
    }

    injector.overrideMethod(proto, 'show', originalMethod => {
        return function (...args) {
            if (extensionSettings?.get_boolean('alt-tab-mru-order'))
                reorderAppSwitcher(this);

            return originalMethod.call(this, ...args);
        };
    });
}

// Icons, boxes and arrows are parallel arrays in the shell, so all three take the same permutation.
function reorderAppSwitcher(popup) {
    const switcherList = popup?._switcherList;
    const icons = popup?._items;
    const boxes = switcherList?._items;
    const arrows = switcherList?._arrows;
    const list = switcherList?._list;

    if (!icons || !boxes || !arrows || typeof list?.set_child_at_index !== 'function')
        return;

    if (icons.length < 2 || boxes.length !== icons.length || arrows.length !== icons.length)
        return;

    const order = icons.map((_icon, index) => index);
    order.sort((a, b) => lastUsed(icons[b]) - lastUsed(icons[a]));

    for (const array of [icons, boxes, arrows]) {
        const sorted = order.map(index => array[index]);
        sorted.forEach((item, index) => {
            array[index] = item;
        });
    }

    boxes.forEach((box, index) => list.set_child_at_index(box, index));
}

// get_tab_list sinks minimized windows, so it cannot rank parked apps; the user time is what the shell itself compares.
function lastUsed(icon) {
    let latest = 0;

    for (const window of icon.cachedWindows ?? [])
        latest = Math.max(latest, window.get_user_time());

    return latest;
}
