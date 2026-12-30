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
        st:getLibrary():open()
        UIManager:scheduleIn(25, function()
            UIManager:forceRePaint()
            require("device").screen:shot(conf.path)
            print("LIBSHOT done")
            UIManager:quit()
        end)
    end)
end
return P
