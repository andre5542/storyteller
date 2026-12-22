-- Test driver for e2e/annotation-sync: does what a reader would do in the
-- Storyteller plugin (sign in, download, highlight, bookmark, edit, delete,
-- sync) by calling KOReader's and the plugin's own code, then writes what the
-- book holds to a JSON file and quits. Inactive unless STORYTELLER_E2E_SCRIPT
-- names a script file.

local Event = require("ui/event")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local json = require("rapidjson")
local lfs = require("libs/libkoreader-lfs")
local logger = require("logger")

local SCRIPT = os.getenv("STORYTELLER_E2E_SCRIPT")
local OUT = os.getenv("STORYTELLER_E2E_OUT")

-- One run across the FileManager and ReaderUI instances of this plugin.
local run = package.loaded["e2edriver_state"] or { step = 1, results = {}, configured = false }
package.loaded["e2edriver_state"] = run

local function say(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[#parts + 1] = tostring(select(i, ...)) end
    io.stdout:write("E2E: ", table.concat(parts, " "), "\n")
    io.stdout:flush()
end

local function readScript()
    local f = assert(io.open(SCRIPT, "r"))
    local text = f:read("*a")
    f:close()
    return json.decode(text)
end

local function writeOut()
    local f = io.open(OUT, "w")
    if not f then return end
    f:write(json.encode(run.results, { pretty = true }))
    f:close()
end

local function fail(message)
    say("FAIL", message)
    run.results.error = message
    writeOut()
    UIManager:scheduleIn(0.5, function() UIManager:quit() end)
end

local Driver = WidgetContainer:extend{
    name = "e2edriver",
    is_doc_only = false,
}

function Driver:init()
    if not SCRIPT then return end
    say("driver loaded in", self.ui and self.ui.document and "ReaderUI" or "FileManager")
    run.script = run.script or readScript()
    -- The emulator has no Wi-Fi to switch on: treat the network as up. A
    -- stopped server still fails each request, as on a device with no signal.
    local NetworkMgr = require("ui/network/manager")
    NetworkMgr.isConnected = function() return true end
    NetworkMgr.isOnline = function() return true end
    NetworkMgr.runWhenConnected = function(_, callback) callback() end
    NetworkMgr.runWhenOnline = function(_, callback) callback() end
    if not self.ui.document then
        UIManager:scheduleIn(1, function() self:fileManagerSteps() end)
    end
end

function Driver:plugin()
    return self.ui.storyteller
end

function Driver:configure()
    if run.configured then return true end
    local st = self:plugin()
    if not st then fail("the Storyteller plugin is not loaded") return false end
    local script = run.script
    if script.token then
        st.config:setServerUrl(script.server_url)
        st.config:saveAuth(script.token, script.user)
        say("signed in as", script.user.username)
    end
    run.configured = true
    return true
end

-- In the file browser: download the book through the plugin, then open it.
function Driver:fileManagerSteps()
    if not self:configure() then return end
    local script = run.script
    local st = self:plugin()
    local path = script.book_path
    if lfs.attributes(path, "mode") ~= "file" then
        say("downloading", script.book_uuid, "to", path)
        st.downloader:download({ uuid = script.book_uuid }, "ebook", path, false)
    end
    local waited = 0
    local function check()
        local Sidecar = require("st_sidecar")
        if lfs.attributes(path, "mode") == "file" and Sidecar:read(path) then
            say("downloaded", path)
            run.results.downloaded = true
            UIManager:scheduleIn(1, function()
                local widget = UIManager:getTopmostVisibleWidget()
                if widget and widget.name ~= "filemanager" and widget ~= self.ui then UIManager:close(widget) end
                require("apps/reader/readerui"):showReader(path)
            end)
            return
        end
        waited = waited + 1
        if waited > 120 then return fail("the download did not finish") end
        UIManager:scheduleIn(1, check)
    end
    UIManager:scheduleIn(1, check)
end

function Driver:onReaderReady()
    if not SCRIPT then return end
    if not self:configure() then return end
    -- Let the plugin finish its own open (its sync waits 3 s; this waits
    -- for that one to start, then runs the script's syncs after it).
    UIManager:scheduleIn(1, function() self:nextStep() end)
end

function Driver:doc()
    return self.ui.document
end

function Driver:find(text)
    local ok, results = pcall(function()
        return self:doc():findAllText(text, false, 0, 5, false)
    end)
    if not ok or type(results) ~= "table" or not results[1] then return nil end
    return results[1].start, results[1]["end"]
end

local function contains(haystack, needle)
    return type(haystack) == "string" and haystack:find(needle, 1, true) ~= nil
end

function Driver:findItem(step)
    for index, item in ipairs(self.ui.annotation.annotations) do
        if step.text and item.drawer and contains(item.text, step.text) then return index, item end
        if step.bookmark_chapter and not item.drawer and item.chapter == step.bookmark_chapter then
            return index, item
        end
    end
end

function Driver:listItems()
    local items = {}
    for _, item in ipairs(self.ui.annotation.annotations) do
        items[#items + 1] = {
            kind = item.drawer and "highlight" or "bookmark",
            text = item.text,
            color = item.color,
            note = item.note,
            chapter = item.chapter,
            page = item.page,
            pos0 = item.pos0,
            pos1 = item.pos1,
        }
    end
    return items
end

function Driver:sync(step, done)
    local st = self:plugin()
    local annotations = st.annotations
    annotations:unschedule()
    if not annotations:prepare() then return fail("the plugin does not sync this book (no Storyteller sidecar?)") end
    local summary
    local started = annotations.plugin.api:run(function()
        summary = annotations:run()
    end, {
        owner = annotations,
        key = "annotations",
        finished = function(ok)
            say("sync finished", ok, summary and summary.kind,
                "sent", summary and summary.sent, "added", summary and summary.added,
                "removed", summary and summary.removed, "updated", summary and summary.updated,
                "unplaced", summary and summary.unplaced)
            done(summary or { kind = "failed" })
        end,
    })
    if not started then
        -- The plugin's own sync is running: wait for it, then sync again.
        UIManager:scheduleIn(0.5, function() self:sync(step, done) end)
    end
end

function Driver:runStep(step, done)
    local ui = self.ui
    local op = step.op
    say("step", op, step.text or step.bookmark_chapter or "")
    if op == "highlight" then
        local pos0, pos1 = self:find(step.text)
        if not pos0 then return fail("text not found: " .. step.text) end
        local item = {
            pos0 = pos0,
            pos1 = pos1,
            page = pos0,
            text = self:doc():getTextFromXPointers(pos0, pos1),
            drawer = "lighten",
            color = step.color or "yellow",
            note = step.note,
            chapter = ui.toc:getTocTitleByPage(pos0),
        }
        local index = ui.annotation:addItem(item)
        ui:handleEvent(Event:new("AnnotationsModified",
            { item, nb_highlights_added = 1, nb_notes_added = item.note and 1 or nil, index_modified = index }))
        return done({ text = item.text })
    elseif op == "bookmark" then
        local pos0 = self:find(step.text)
        if not pos0 then return fail("text not found: " .. step.text) end
        ui.rolling:onGotoXPointer(pos0)
        UIManager:scheduleIn(0.5, function()
            ui.bookmark:toggleBookmark()
            UIManager:scheduleIn(0.5, function()
                ui:handleEvent(Event:new("GotoPage", 1))
                done({})
            end)
        end)
        return
    elseif op == "edit" then
        local _, item = self:findItem(step)
        if not item then return fail("no highlight with " .. tostring(step.text)) end
        local had_note = item.note ~= nil
        if step.color then item.color = step.color end
        if step.note ~= nil then item.note = step.note ~= "" and step.note or nil end
        local event = { item }
        if had_note ~= (item.note ~= nil) then event.nb_notes_added = item.note and 1 or -1 end
        ui:handleEvent(Event:new("AnnotationsModified", event))
        return done({})
    elseif op == "delete" then
        local index = self:findItem(step)
        if not index then return fail("nothing to delete for " .. tostring(step.text or step.bookmark_chapter)) end
        ui.bookmark:removeItemByIndex(index)
        return done({})
    elseif op == "sync" then
        return self:sync(step, done)
    elseif op == "wait" then
        UIManager:scheduleIn(step.seconds or 1, function() done({}) end)
        return
    elseif op == "goto" then
        -- Show the page that holds `text`.
        local pos0 = self:find(step.text)
        if not pos0 then return fail("text not found: " .. step.text) end
        ui.rolling:onGotoXPointer(pos0)
        UIManager:scheduleIn(1, function() done({}) end)
        return
    elseif op == "dismiss" then
        -- Close what sits above the book (a sync prompt), so the page shows.
        local stack = UIManager._window_stack
        local above = {}
        for i = #stack, 1, -1 do
            if stack[i].widget == ui then break end
            table.insert(above, stack[i].widget)
        end
        for _, widget in ipairs(above) do UIManager:close(widget) end
        UIManager:scheduleIn(1, function() done({ closed = #above }) end)
        return
    elseif op == "list" then
        -- KOReader's own list of the book's highlights and bookmarks.
        ui.bookmark:onShowBookmark()
        UIManager:scheduleIn(1, function() done({}) end)
        return
    elseif op == "shot" then
        -- A picture of the screen as it is now (for the report).
        UIManager:forceRePaint()
        local Screen = require("device").screen
        Screen:shot(step.path)
        return done({ path = step.path })
    elseif op == "dump" then
        return done({ items = self:listItems() })
    elseif op == "page" then
        -- The text on the page now, corner to corner, without selecting it.
        local Screen = require("device").screen
        local range = self:doc():getTextFromPositions({ x = 0, y = 0 },
            { x = Screen:getWidth() - 1, y = Screen:getHeight() - 1 }, true)
        return done({ text = range and range.text or "" })
    elseif op == "answer" then
        -- When the plugin asks which position to keep, press `button` on its
        -- dialog. `asked` is false when it did not ask within `seconds`.
        local sync = self:plugin().sync
        local waited = 0
        local function look()
            local dialog = sync.conflict_dialog
            if dialog then
                for _, row in ipairs(dialog.buttons) do
                    for _, button in ipairs(row) do
                        if button.text == step.button then
                            local title = dialog.title
                            button.callback()
                            UIManager:scheduleIn(1, function() done({ asked = true, title = title }) end)
                            return
                        end
                    end
                end
                return fail("the sync dialog has no button " .. tostring(step.button))
            end
            waited = waited + 0.5
            if waited >= (step.seconds or 20) then return done({ asked = false }) end
            UIManager:scheduleIn(0.5, look)
        end
        return look()
    elseif op == "pushed" then
        -- Wait for the plugin's own auto sync to send the page turned to.
        local sync = self:plugin().sync
        local waited = 0
        local function look()
            if not sync:hasPendingProgress() then return done({ pushed = true, waited = waited }) end
            waited = waited + 0.5
            if waited >= (step.seconds or 40) then
                return done({ pushed = false, asked = sync.conflict_dialog ~= nil })
            end
            UIManager:scheduleIn(0.5, look)
        end
        return look()
    elseif op == "turn" then
        -- One page forward, as a reader's tap or key would (reading stats).
        ui:handleEvent(Event:new("GotoViewRel", step.count or 1))
        UIManager:scheduleIn(0.5, function() done({}) end)
        return
    elseif op == "statssend" then
        -- End the plugin's reading session and send the outbox now, waiting
        -- for the answer (closing the book sends too, but KOReader quits
        -- before that request would finish).
        local stats = self:plugin().stats
        if not stats then return fail("the plugin has no reading stats") end
        stats:stop()
        local queued = #stats:outbox()
        local summary
        local started = stats.plugin.api:run(function() summary = stats:run() end, {
            owner = stats,
            key = "stats",
            finished = function()
                say("stats send finished", summary and summary.kind, "sent", summary and summary.sent)
                done({ queued = queued, kind = summary and summary.kind, sent = summary and summary.sent,
                       left = #stats:outbox() })
            end,
        })
        if not started then UIManager:scheduleIn(0.5, function() self:runStep(step, done) end) end
        return
    elseif op == "library" then
        -- The plugin's Library view (books on the device; works offline).
        local st = self:plugin()
        if not (st and st.getLibrary) then return fail("this plugin has no Library view") end
        local lib = st:getLibrary()
        local ok, err = pcall(function() lib:open() end)
        if not ok then return fail("Library view: " .. tostring(err)) end
        UIManager:scheduleIn(2, function()
            local titles = {}
            for _, e in ipairs(lib.entries or {}) do
                titles[#titles + 1] = e.title or e.display_title or e.path or "?"
            end
            done({ entries = #(lib.entries or {}), titles = titles })
        end)
        return
    elseif op == "menu" then
        -- Open the reader menu at the entry named `text` (best effort, for a
        -- picture of the plugin's menu).
        ui.menu:onShowMenu()
        UIManager:scheduleIn(1, function()
            local found = false
            local container = ui.menu.menu_container
            local touch = container and container[1]
            if touch and touch.tab_item_table then
                for tab_index, tab in ipairs(touch.tab_item_table) do
                    for _, item in ipairs(tab) do
                        if item.text == step.text then
                            pcall(function()
                                touch:switchMenuTab(tab_index)
                                touch:onMenuSelect(item)
                            end)
                            found = true
                            break
                        end
                    end
                    if found then break end
                end
            end
            UIManager:scheduleIn(1, function() done({ found = found }) end)
        end)
        return
    end
    fail("unknown step " .. tostring(op))
end

function Driver:nextStep()
    local steps = run.script.steps
    local step = steps[run.step]
    if not step then
        say("all steps done")
        run.results.done = true
        writeOut()
        -- Close the book the usual way (settings saved, plugin hooks run),
        -- then leave KOReader.
        UIManager:scheduleIn(0.5, function()
            self.ui:onClose()
            UIManager:scheduleIn(3, function() UIManager:quit() end)
        end)
        return
    end
    run.step = run.step + 1
    local ok, err = pcall(function()
        self:runStep(step, function(result)
            result.op = step.op
            result.label = step.label
            run.results.steps = run.results.steps or {}
            table.insert(run.results.steps, result)
            writeOut()
            UIManager:scheduleIn(step.after or 0.5, function() self:nextStep() end)
        end)
    end)
    if not ok then
        logger.warn("e2edriver step failed", err)
        fail("step " .. tostring(step.op) .. " raised " .. tostring(err))
    end
end

return Driver
