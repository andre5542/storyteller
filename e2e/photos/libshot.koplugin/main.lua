-- For run.py: signs the Storyteller plugin in, opens its library, takes a
-- picture and quits. Inactive unless LIBSHOT names the settings file.
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local json = require("rapidjson")
local CONF = os.getenv("LIBSHOT")
local P = WidgetContainer:extend{ name = "libshot", is_doc_only = false }
function P:init()
    if not CONF or self.ui.document or package.loaded["libshot_ran"] then return end
    package.loaded["libshot_ran"] = true
    local f = assert(io.open(CONF)); local conf = json.decode(f:read("*a")); f:close()
    local N = require("ui/network/manager")
    N.isConnected = function() return true end
    N.isOnline = function() return true end
    N.isWifiOn = function() return true end
    N.runWhenConnected = function(_, c) c() end
    N.runWhenOnline = function(_, c) c() end
    UIManager:scheduleIn(2, function()
        local st = self.ui.storyteller
        st.config:setServerUrl(conf.server_url)
        st.config:saveAuth(conf.token, conf.user)
        local lfs = require("libs/libkoreader-lfs")
        local todo = {}
        for title, uuid in pairs(conf.books) do todo[#todo + 1] = { title, uuid } end
        table.sort(todo, function(a, b) return a[1] < b[1] end)
        local function closeAbove()
            local stack = UIManager._window_stack
            for i = #stack, 1, -1 do if stack[i].widget == self.ui then break end UIManager:close(stack[i].widget) end
        end
        local function library()
            closeAbove()
            st:getLibrary():open()
            UIManager:scheduleIn(20, function()
                UIManager:forceRePaint()
                require("device").screen:shot(conf.path)
                print("LIBSHOT done")
                UIManager:quit()
            end)
        end
        local function get(i)
            closeAbove()
            if i > #todo then return UIManager:scheduleIn(1, library) end
            local path = conf.folder .. "/" .. todo[i][1] .. ".epub"
            st.downloader:download({ uuid = todo[i][2] }, "ebook", path, false)
            local n = 0
            local function look()
                n = n + 1
                if lfs.attributes(path, "mode") == "file" then return UIManager:scheduleIn(1, function() get(i + 1) end) end
                if n > 60 then print("LIBSHOT no", path) return get(i + 1) end
                UIManager:scheduleIn(0.5, look)
            end
            UIManager:scheduleIn(0.5, look)
        end
        get(1)
    end)
end
return P
