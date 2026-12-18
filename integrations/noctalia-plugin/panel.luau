--!strict
-- Panel entry `alerts`: every workspace's current alerts, with an explicit Dismiss per
-- workspace. It is the dismissal route that does not depend on right click. Dismissing
-- hides familiar's alerts only; it never answers a request or changes native urgency.

local P = require("./presentation.luau")

local function dismiss(ids: { string })
    if #ids == 0 then return end
    local argv = { "familiar", "attention", "dismiss" }
    for _, id in ids do table.insert(argv, id) end
    noctalia.runAsync(argv, function(result: any)
        if result.exitCode ~= 0 or result.timedOut then noctalia.log("familiar: dismiss failed: " .. result.stderr) end
    end, 2000)
end

local function section(key: string, title: string, lines: string, ids: { string }): any
    local children = {
        ui.label({ text = title, fontWeight = "bold" }),
        ui.label({ text = lines, maxLines = 12 }),
    }
    if #ids > 0 then
        table.insert(children, ui.button({ key = "dismiss-" .. key, text = "Dismiss", variant = "outline", onClick = function() dismiss(ids) end }))
    end
    return ui.column({ key = "section-" .. key, gap = 4 }, children)
end

local function render()
    local attention: any = noctalia.state.get("familiar/attention")
    local navigation: any = noctalia.state.get("familiar/navigation")
    local now = noctalia.nowMs()
    -- The title stays put; the sections scroll, since the host fixes the panel's height
    -- and a few workspaces with alerts already outgrow it.
    local children = {}
    local view = attention and attention.view
    local healthy = attention ~= nil and attention.health.status == "healthy"
    -- The service publishes a sign of life; the widget is what reloads a stopped one.
    local alive: any = noctalia.state.get(P.SERVICE_ALIVE)
    if alive ~= nil and math.abs(now - alive) >= P.SERVICE_SILENT_MS then
        table.insert(children, ui.label({ key = "status", text = P.SERVICE_STOPPED_LABEL }))
    elseif not healthy or view == nil then
        table.insert(children, ui.label({ key = "status", text = (attention and (attention.configError or attention.viewError)) or P.DISCONNECTED_LABEL }))
    else
        local rows = (navigation and navigation.rows) or {}
        local pills = P.pillsFor(view, { workspaces = rows }, nil, { now = now })
        for _, pill in pills do
            if pill.tooltip ~= nil then
                table.insert(children, section(pill.workspaceId, "Workspace " .. pill.label .. (if pill.output then " (" .. pill.output .. ")" else ""), pill.tooltip, P.dismissIds(pill)))
            end
        end
        local unmapped = P.attentionByWorkspace(view).unmapped
        local lines = P.groupTooltip(view, unmapped, now)
        if lines ~= nil then
            local ids = table.clone(unmapped.episodeIds)
            for _, id in unmapped.diagnosticIds do table.insert(ids, id) end
            table.insert(children, section("unmapped", "No known workspace", lines, ids))
        end
        if #children == 0 then table.insert(children, ui.label({ key = "empty", text = "No current alerts" })) end
    end
    panel.render(ui.column({ key = "alerts", gap = 8, padding = 12, flexGrow = 1 }, {
        ui.label({ key = "title", text = "Agent alerts", fontWeight = "bold" }),
        ui.scroll({ key = "sections", gap = 8, flexGrow = 1 }, children),
    }))
end

function onOpen(_context: string, _extra: string)
    panel.setWantsSecondTicks(true)
    render()
end

function update()
    render()
end

noctalia.state.watch("familiar/attention", function() render() end)
noctalia.state.watch("familiar/navigation", function() render() end)
