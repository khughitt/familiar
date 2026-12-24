import QtQuick
import Quickshell
import Quickshell.Wayland

// The surface a moment is drawn on: a click-through layer over one whole output,
// mapped only while its stage plays. The popup and its preview both draw through this
// one definition, so a preview shows what the popup will.
PanelWindow {
    id: overlay

    readonly property alias stage: moments

    visible: moments.active
    color: "transparent"

    WlrLayershell.namespace: "familiar:desktop-moments"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.exclusionMode: ExclusionMode.Ignore
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

    anchors {
        top: true
        left: true
        right: true
        bottom: true
    }

    mask: Region { item: null }

    Stage {
        id: moments
        anchors.fill: parent
    }
}
