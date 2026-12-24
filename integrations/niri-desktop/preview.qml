import QtQuick
import Quickshell
import "choreography.js" as Choreography
import "preview.js" as Preview

// Plays the moments of one request on one output, through the popup's own overlay,
// stage and choreography table, then exits: 0 when every moment finished, 1 naming the
// first that did not. bin/familiar-popup-preview writes the request; nothing here reads
// or writes the shared state the popup itself consumes.
ShellRoot {
    id: root

    property var request: null
    property int position: -1

    function say(message) {
        console.warn("[familiar-popup-preview] " + message);
    }

    function refuse(message) {
        watchdog.stop();
        pause.stop();
        overlay.stage.stop();
        say(message);
        Qt.exit(1);
    }

    function screenNamed(name) {
        for (let i = 0; i < Quickshell.screens.length; i++) {
            if (Quickshell.screens[i].name === name) return Quickshell.screens[i];
        }
        return null;
    }

    function start() {
        const parsed = Preview.parseRequest(Quickshell.env("FAMILIAR_POPUP_PREVIEW"));
        if (parsed.error !== null) {
            refuse(parsed.error);
            return;
        }
        const screen = screenNamed(parsed.request.output);
        if (screen === null) {
            refuse('no Quickshell screen named "' + parsed.request.output + '"');
            return;
        }
        request = parsed.request;
        overlay.screen = screen;
        playNext();
    }

    function playNext() {
        position += 1;
        if (position >= request.moments.length) {
            if (!request.loop) {
                Qt.exit(0);
                return;
            }
            position = 0;
        }
        const moment = request.moments[position];
        const chosen = moment.choreography !== null ? { name: moment.choreography, error: null }
            : Choreography.choreographyFor(moment.kind, moment.motionPolicy, moment.style);
        // The stage never times out by itself: each moment gets the table's budget.
        const budget = chosen.error === null ? Choreography.budgetFor(chosen.name) : chosen;
        if (budget.error !== null) {
            refuse(moment.label + ": " + budget.error);
            return;
        }
        say(moment.label + ": " + chosen.name);
        watchdog.interval = budget.ms;
        watchdog.restart();
        overlay.stage.play({ sprite: moment.sprite, choreography: chosen.name });
    }

    Overlay {
        id: overlay
    }

    Connections {
        target: overlay.stage
        function onFinished() {
            watchdog.stop();
            pause.start();
        }
        function onFailed(message) { root.refuse(root.request.moments[root.position].label + ": " + message); }
    }

    // Started from the event loop: an exit asked for while the shell is still loading
    // is not an exit.
    Timer {
        interval: 0
        running: true
        onTriggered: root.start()
    }

    // Between moments, so one is seen to end before the next begins.
    Timer {
        id: pause
        interval: 600
        onTriggered: root.playNext()
    }

    Timer {
        id: watchdog
        onTriggered: root.refuse(root.request.moments[root.position].label + ": timed out")
    }
}
