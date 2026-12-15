--!strict
-- Service entry `attention`: the one reader of familiar's files. It polls the workspace
-- feed every 50 ms and attention and its heartbeat every 250 ms, with at most one read
-- in flight per file and no subprocess for polling. When the feed is untrusted it asks
-- Niri directly, read-only, at most every 250 ms and never overlapping. It publishes
-- what the widgets and the panel draw through noctalia.state, only when it changed, and
-- sends the one health notice a disconnection or an unstable episode earns (checking DND
-- itself first).
--
-- Noctalia 5.7 aborts a callback at 25 ms of CPU and, after three in a row (or five in a
-- minute), stops the service for good. So a tick that finds nothing new serialises nothing,
-- aborted work is done again (not at once), and a sign of life lets the widgets see a stop.

local P = require("./presentation.luau")

local NAVIGATION = "familiar/navigation"
local ATTENTION = "familiar/attention"
local POLL_MS = 50
local SLOW_EVERY = 5
local FALLBACK_SPACING_MS = 250
local FALLBACK_CURRENT_MS = 2000
local NOTICE_SPACING_MS = 60000
-- A missing or mismatched heartbeat is also what a coordinator starting or restarting
-- looks like for a moment; only one that persists this long is a disconnection. A stale
-- heartbeat (over ten seconds) needs no such wait.
local CONFIRM_MS = 3000

local startedAt = noctalia.nowMs()
local desktopSession = noctalia.getenv("NIRI_SOCKET") or ""
local bootId = ""

-- Core's default, or an absolute override; anything else is refused, never resolved
-- against the plugin's directory.
local stateDir: string? = nil
local configError: string? = nil
do
    local override = noctalia.getenv("FAMILIAR_STATE_DIR")
    if override ~= nil then
        if string.sub(override, 1, 1) == "/" then stateDir = override
        else configError = "FAMILIAR_STATE_DIR must be an absolute path" end
    else
        local home = noctalia.getenv("HOME")
        if home ~= nil and string.sub(home, 1, 1) == "/" then stateDir = home .. "/.local/state/familiar"
        else configError = "HOME must be an absolute path" end
    end
end

local reading = { topology = false, attention = false, health = false }
local bytes: { [string]: string? } = {}
local topology: any = nil
local view: any = nil
local viewError: string? = nil
local healthRecord: any = nil
local healthInvalid = false
-- Heavy work under way, by name and start. Work still here was aborted: it is done again,
-- but only after a pause, since the load that aborted it probably lasts, and four tries
-- span 15 s while five overruns in a minute stop the service. The workspace feed is trusted
-- for only two seconds, and is small enough to try again sooner.
local RETRY_MS = 5000
local FEED_RETRY_MS = 500
local started: { [string]: number } = {}
local function begin(work: string, pause: number): boolean
    local now = noctalia.nowMs()
    if started[work] ~= nil and math.abs(now - started[work]) < pause then return false end
    started[work] = now
    return true
end
local function finish(work: string)
    started[work] = nil
end

local tick = 0
local beatAt = -math.huge

-- The read-only fallback: generation changes whenever the feed becomes trusted again,
-- so a reply that started before cannot overwrite it.
local fallback = { inflight = false, startedAt = -math.huge, rows = nil :: any, at = -math.huge, failed = false }
local feedGeneration = 0
local feedTrusted = false
local NO_ROWS = {}
local lastRows: any = NO_ROWS

local disconnected = false
local unhealthySince: number? = nil
local failureGeneration = 0
-- An unstable episode runs from the first healthy reading with crashes at the threshold
-- to the first healthy reading below it; readings that are not healthy (each restart
-- passes through `mismatched`) leave it as it is. `unstable`, what the widgets show,
-- follows the open episode, so a restart does not blink the warning off.
local unstable = false
local unstableEpisode = false
local unstableGeneration = 0
-- Shared by both notices: at most one a minute, whichever asks.
local noticeAt = -math.huge

-- The rows are a new table at every feed write (each second), so once their identity has
-- changed they are compared by content: a dozen small rows, never the attention view.
local sentNavigation = { mode = "", rows = nil :: any, encoded = "" }
local function publishNavigation(mode: string, rows: any)
    if sentNavigation.mode == mode and sentNavigation.rows == rows then return end
    local value = { mode = mode, rows = rows }
    local encoded = noctalia.json.encode(value)
    if encoded ~= sentNavigation.encoded then noctalia.state.set(NAVIGATION, value) end
    sentNavigation = { mode = mode, rows = rows, encoded = encoded }
end

-- `view` is a new table only when attention.json's bytes changed; the rest are scalars.
local sentAttention: any = nil
local function publishAttention(health: any)
    local sent = sentAttention
    if sent ~= nil and sent.view == view and sent.viewError == viewError and sent.configError == configError
        and sent.health.status == health.status and sent.health.disconnected == health.disconnected
        and sent.health.crashes == health.crashes and sent.health.unstable == health.unstable then
        return
    end
    if not begin("publish attention", RETRY_MS) then return end
    local value = { view = view, viewError = viewError, configError = configError, health = health }
    noctalia.state.set(ATTENTION, value)
    sentAttention = value
    finish("publish attention")
end

local evaluate: () -> ()

local function read(name: string, file: string, handle: (string?) -> ())
    if stateDir == nil or reading[name] then return end
    reading[name] = noctalia.readFileAsync(stateDir .. file, function(data: string?, _err: string?)
        reading[name] = false
        if data == bytes[name] then return end
        if not begin("read " .. name, if name == "topology" then FEED_RETRY_MS else RETRY_MS) then return end
        handle(data)
        bytes[name] = data
        finish("read " .. name)
        evaluate()
    end)
end

local function decoded(data: string?): (any, boolean)
    if data == nil then return nil, false end
    local value = noctalia.json.decode(data)
    return value, value == nil
end

local function onTopology(data: string?)
    local value = decoded(data)
    topology = if value ~= nil then (P.validateTopology(value)) else nil
end

local function onAttention(data: string?)
    local value, broken = decoded(data)
    if data == nil then
        view, viewError = nil, nil
    elseif broken then
        view, viewError = nil, "attention.json: invalid json"
    else
        view, viewError = P.validateView(value)
    end
end

local function onHealth(data: string?)
    local value, broken = decoded(data)
    healthRecord, healthInvalid = value, broken
end

local function startFallback(now: number)
    if fallback.inflight or now - fallback.startedAt < FALLBACK_SPACING_MS then return end
    fallback.inflight = true
    fallback.startedAt = now
    local generation = feedGeneration
    local queued = noctalia.runAsync({ "niri", "msg", "-j", "workspaces" }, function(result: any)
        fallback.inflight = false
        if generation ~= feedGeneration or feedTrusted then return end
        local rows = nil
        if result.exitCode == 0 and not result.timedOut and not result.stdoutTruncated then
            rows = P.rowsFromNiri(noctalia.json.decode(result.stdout))
        end
        if rows ~= nil then
            fallback.rows, fallback.at, fallback.failed = rows, noctalia.nowMs(), false
            lastRows = rows
        else
            fallback.failed = true
        end
        evaluate()
    end, FALLBACK_CURRENT_MS)
    if not queued then fallback.inflight = false end
end

-- One notice per failure or unstable episode, at most one a minute across both, only
-- after an exact `off` from Noctalia's own DND query. A notice the minute or DND refuses
-- is dropped, never delayed; `current` drops a reply whose cause has since ended.
local function notice(now: number, body: string, current: () -> boolean)
    if now - noticeAt < NOTICE_SPACING_MS then return end
    noticeAt = now
    noctalia.runAsync({ "noctalia", "msg", "notification-dnd-status" }, function(result: any)
        if not current() then return end
        if result.exitCode == 0 and not result.timedOut and not result.stdoutTruncated and result.stdout == "off" then
            noctalia.notify("familiar", body)
        end
    end, 2000)
end

local function disconnectedNotice(now: number)
    local generation = failureGeneration
    notice(now, P.DISCONNECTED_LABEL, function() return generation == failureGeneration and disconnected end)
end

local function unstableNotice(now: number)
    local generation = unstableGeneration
    notice(now, P.UNSTABLE_NOTICE, function() return generation == unstableGeneration and unstableEpisode end)
end

function evaluate()
    local now = noctalia.nowMs()
    local live = { now = now, bootId = bootId, desktopSession = desktopSession }

    local trust = P.topologyTrust(topology, live)
    local mode, rows
    if trust == "trusted" then
        if not feedTrusted then feedGeneration += 1 end
        feedTrusted = true
        lastRows = topology.workspaces
        mode, rows = "feed", topology.workspaces
    else
        feedTrusted = false
        startFallback(now)
        if fallback.rows ~= nil and not fallback.failed and now - fallback.at <= FALLBACK_CURRENT_MS then
            mode, rows = "fallback", fallback.rows
        else
            mode, rows = "unavailable", lastRows
        end
    end
    publishNavigation(mode, rows)

    local options: any = { now = now, bootId = bootId, desktopSession = desktopSession }
    if view ~= nil and view.desktop.instanceId ~= nil then options.instanceId = view.desktop.instanceId end
    local status = if healthInvalid then "invalid" else P.healthStatus(healthRecord, options)
    -- A heartbeat left from another boot or desktop session counts as missing during the
    -- startup grace: the new coordinator has not written its own yet.
    local transitional = status == "missing" or status == "mismatched"
    local starting = transitional and now - startedAt < P.HEALTH_GRACE_MS
    local unhealthy = status ~= "healthy" and not starting
    if not unhealthy then unhealthySince = nil
    elseif unhealthySince == nil then unhealthySince = now end
    local down = unhealthy and (not transitional or now - (unhealthySince :: number) >= CONFIRM_MS)
    if down ~= disconnected then
        disconnected = down
        failureGeneration += 1
        if down then disconnectedNotice(now) end
    end

    local crashes = if healthInvalid then nil else P.crashCount(healthRecord, live)
    local atThreshold = crashes ~= nil and crashes >= P.UNSTABLE_CRASHES
    if status == "healthy" and atThreshold ~= unstableEpisode then
        unstableEpisode = atThreshold
        unstableGeneration += 1
        if atThreshold then unstableNotice(now) end
    end
    -- A reading that cannot state two crashes (another epoch's record, or none) shows no
    -- count it does not have; one that lasts becomes a disconnection, which hides it anyway.
    unstable = unstableEpisode and atThreshold
    publishAttention({ status = status, disconnected = down, crashes = crashes, unstable = unstable })
end

function update()
    tick += 1
    read("topology", "/niri-workspaces.json", onTopology)
    if tick % SLOW_EVERY == 1 then
        read("attention", "/attention.json", onAttention)
        read("health", "/attention-health.json", onHealth)
    end
    evaluate()
    -- Last, so that it vouches for a tick that finished.
    local now = noctalia.nowMs()
    if math.abs(now - beatAt) >= P.SERVICE_BEAT_MS then
        noctalia.state.set(P.SERVICE_ALIVE, now)
        beatAt = now
    end
end

-- The boot this desktop runs in, read once with `cat`: Noctalia 5.7's readFileAsync asks
-- for 4 MiB + 1 bytes in one read, which Linux refuses for a sysctl file. An unreadable
-- boot ID is a fault the bar names; left empty it would only read as a disconnection.
local BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id"
local function bootIdUnreadable(reason: string)
    configError = configError or ("cannot read the boot ID (" .. BOOT_ID_PATH .. "): " .. reason)
    evaluate()
end
local bootQueued = noctalia.runAsync({ "cat", BOOT_ID_PATH }, function(result: any)
    local id = (string.gsub(result.stdout, "%s+$", ""))
    if result.timedOut then bootIdUnreadable("timed out")
    elseif result.exitCode ~= 0 then bootIdUnreadable(if result.stderr ~= "" then result.stderr else "exit " .. tostring(result.exitCode))
    elseif result.stdoutTruncated or id == "" then bootIdUnreadable("unexpected output")
    else
        bootId = id
        evaluate()
    end
end, 2000)
if not bootQueued then bootIdUnreadable("the host refused to run cat") end
noctalia.setUpdateInterval(POLL_MS)
