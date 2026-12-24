import QtQuick
import "choreography.js" as Choreography

// The popup's stage: one sprite, and a player that walks a planned choreography. It
// knows nothing of episodes, reservations or outputs and uses no shell types, so it
// plays in whatever window hosts it. play() ends in exactly one of finished() and
// failed(); stop() ends it silently.
Item {
    id: stage
    clip: true

    signal finished()
    signal failed(string message)

    // True from play() until the moment ends. The host maps its window while it holds.
    readonly property bool active: moment !== null
    // { sprite: an absolute path, choreography: a name in choreography.js }
    property var moment: null
    // The planned steps, once the stage has a size and the sprite has loaded.
    property var steps: null
    property int position: 0
    // The first timed step is held until the host's window has presented a frame.
    // Mapping the window and uploading the sprite texture land in that frame;
    // starting the clock before it spends the opening of a 250 ms entry on frames
    // that never reach the screen.
    property bool framePresented: false
    property bool awaitingFrame: false
    property var tweens: []

    function play(next) {
        stop();
        moment = next;
        Qt.callLater(planWhenReady);
    }

    function stop() {
        hold.stop();
        for (let i = 0; i < tweens.length; i++) {
            tweens[i].stop();
            tweens[i].destroy();
        }
        tweens = [];
        awaitingFrame = false;
        framePresented = false;
        steps = null;
        position = 0;
        moment = null;
    }

    function fail(message) {
        stop();
        failed(message);
    }

    function planWhenReady() {
        if (moment === null || steps !== null || width <= 0 || height <= 0) return;
        if (sprite.status === Image.Error) {
            fail('sprite failed to load: "' + moment.sprite + '"');
            return;
        }
        if (sprite.status !== Image.Ready) return;
        // The image's own size: while the sprite has no height of its own, its
        // implicit size follows its (zero) width and is no measure of the art.
        const planned = Choreography.plan(moment.choreography,
            { width: width, height: height, aspect: sprite.sourceSize.width / sprite.sourceSize.height });
        if (planned.error !== null) {
            fail(planned.error);
            return;
        }
        steps = planned.steps;
        position = 0;
        advance();
    }

    // Applies poses at once, then starts the next timed step or ends the moment.
    function advance() {
        while (position < steps.length && steps[position].pose !== undefined) {
            const pose = steps[position].pose;
            sprite.height = pose.height;
            sprite.x = pose.x;
            sprite.y = pose.y;
            sprite.rotation = pose.rotation;
            sprite.opacity = pose.opacity;
            sprite.squash = pose.squash;
            sprite.sway = pose.sway;
            position += 1;
        }
        if (position >= steps.length) {
            stop();
            finished();
            return;
        }
        if (!framePresented) {
            awaitingFrame = true;
            return;
        }
        const step = steps[position];
        if (step.hold !== undefined) {
            hold.interval = step.hold;
            hold.start();
            return;
        }
        const started = [];
        for (let i = 0; i < step.tweens.length; i++) {
            const tween = tweenComponent.createObject(stage, {
                property: step.tweens[i].property, to: step.tweens[i].to, duration: step.ms,
            });
            tween.easing.type = Easing[step.tweens[i].easing];
            tween.finished.connect(function() { stage.tweenFinished(tween); });
            started.push(tween);
        }
        tweens = started;
        for (let i = 0; i < started.length; i++) started[i].start();
    }

    function tweenFinished(tween) {
        const left = tweens.filter(function(other) { return other !== tween; });
        if (left.length === tweens.length) return;
        tween.destroy();
        tweens = left;
        if (left.length === 0) stepFinished();
    }

    function stepFinished() {
        position += 1;
        advance();
    }

    function frameSwapped() {
        awaitingFrame = false;
        framePresented = true;
        advance();
    }

    onWidthChanged: Qt.callLater(planWhenReady)
    onHeightChanged: Qt.callLater(planWhenReady)

    Image {
        id: sprite
        source: stage.moment === null ? "" : "file://" + stage.moment.sprite
        asynchronous: true
        cache: false
        smooth: true
        // A tilted sprite shows its quad's own edge, and error art runs to its
        // image bounds.
        antialiasing: true
        fillMode: Image.PreserveAspectFit
        width: implicitHeight > 0 ? height * implicitWidth / implicitHeight : 0
        onStatusChanged: stage.planWhenReady()

        // Above zero the sprite is that much flatter and wider, below it taller and
        // thinner. It is held at its bottom edge, so a landing flattens onto the floor.
        property real squash: 0
        // A lean from where the sprite stands: its own bottom edge, or the stage's
        // while that edge is below it. The row it stands on stays put and each row
        // above shifts sideways, the top by this share of the standing height, so a
        // sprite's feet or pot never swing as they would under a rotation.
        property real sway: 0
        readonly property real standing: Math.min(height, stage.height - y)
        // Both act after the rotation, along the stage's axes: a squash flattens
        // towards the floor and a lean shifts sideways, whichever way the sprite is turned.
        transform: [
            Scale {
                origin.x: sprite.width / 2
                origin.y: sprite.height
                xScale: 1 + sprite.squash
                yScale: 1 - sprite.squash
            },
            Matrix4x4 {
                matrix: Qt.matrix4x4(1, -sprite.sway, 0, sprite.sway * sprite.standing, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
            }
        ]
    }

    Connections {
        target: sprite.Window.window
        enabled: stage.awaitingFrame
        function onFrameSwapped() { stage.frameSwapped(); }
    }

    Component {
        id: tweenComponent
        NumberAnimation { target: sprite }
    }

    Timer {
        id: hold
        repeat: false
        onTriggered: stage.stepFinished()
    }
}
