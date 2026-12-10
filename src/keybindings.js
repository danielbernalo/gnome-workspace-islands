import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { trace } from './log.js';

// Shortcuts must keep working while the overview is open; otherwise Super+N is
// typed into the search entry instead of switching workspaces.
export const SHORTCUT_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

export class Keybindings {
    constructor(settings) {
        this._settings = settings;
        this._registered = [];
    }

    add(name, handler, modes = SHORTCUT_MODES) {
        const added = Main.wm.addKeybinding(
            name,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            modes,
            handler
        );

        const ok = added !== Meta.KeyBindingAction.NONE;
        trace('addKeybinding', name, `modes=${modes}`, `ok=${ok}`);

        if (!ok) {
            console.warn(`workspace-islands: could not register keybinding "${name}"`);
            return false;
        }

        this._registered.push(name);
        return true;
    }

    removeAll() {
        for (const name of this._registered)
            Main.wm.removeKeybinding(name);

        this._registered = [];
    }
}
