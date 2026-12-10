// Shared trace logging for workspace-islands.
//
// Everything printed here is prefixed with WI-TRACE so a full reproduction can
// be collected with:
//
//   journalctl -b --no-pager | grep WI-TRACE
//
// Keep the prefix stable: it is the contract between the extension and whoever
// reads the journal afterwards.

let sequence = 0;

export function trace(...parts) {
    sequence += 1;
    console.log(`WI-TRACE#${sequence}`, ...parts);
}

export function describeWindow(window) {
    if (!window)
        return 'none';

    try {
        const cls = window.get_wm_class?.() ?? window.get_wm_instance?.() ?? '?';
        const title = window.get_title?.() ?? '?';
        const monitor = window.get_monitor?.() ?? -1;
        const workspace = window.get_workspace?.()?.index?.() ?? -1;
        return `"${title}" [${cls}] mon=${monitor} native_ws=${workspace + 1}`;
    } catch (error) {
        return `<window error: ${error}>`;
    }
}

// Duck-typed on Registry: { states: MonitorState[] } where each state exposes
// connector, activeIndex, size and windowsOn(i).
export function describeStates(registry) {
    const lines = [];
    if (!registry?.states)
        return lines;

    for (const state of registry.states) {
        const workspaces = [];
        for (let i = 0; i < state.size; i++) {
            const classes = state.windowsOn(i).map(window => {
                try {
                    return window.get_wm_class?.() ?? window.get_title?.() ?? '?';
                } catch {
                    return '?';
                }
            });
            workspaces.push(`ws${i + 1}=${classes.length ? classes.join('|') : '-'}`);
        }

        lines.push(`${state.connector} active=${state.activeIndex + 1}/${state.size} ${workspaces.join(' ')}`);
    }

    return lines;
}
